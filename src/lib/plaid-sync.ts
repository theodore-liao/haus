import { prisma } from "./db";
import { getPlaidClient, plaidErr, SOFT_PLAID_CODES, walkTransactionSync, withPlaidRetry } from "./plaid";
import {
  isRetirementType,
  mapPlaidToHausType,
  plaidCurrentBalance,
  retainedHausType,
  retirementKindFromHaus,
} from "./account-types";
import { FIXED_USD_ID, TRANSFER_CATEGORIES } from "./constants";
import { startOfDay } from "./format";
import { matchesOwner, type OwnerFilter } from "./owners";
import { propertyDebt, vehicleDebt } from "./property";
import { enrichHoldingsQuotes } from "./quotes";
import { loadCryptoLots, lotValue } from "./crypto-lots";
import type { AccountBase, InvestmentsHoldingsGetResponse, Transaction } from "plaid";
import { plaidAccessToken } from "./token-crypto";
import { clearCardPaymentCache, loadCardPaymentFlags } from "./card-payments";
import { merchantKey as normalizeMerchantKey, ruleKeyBase, ruleKeyIsMatched } from "./categories";
import { moveBudgetExcluded } from "./budget-excluded";
import { archiveEquityEvents, archiveTransactions } from "./saved-txns";
import { chargeDay, storedChargeDay } from "./txn-date";
import { dayKey, localDayKey } from "./range";
import {
  deleteTxnUserEdit,
  hasTxnUserFields,
  preservedUserFields,
  readTxnUserEdit,
  stashTxnUserEdit,
  type TxnUserFields,
} from "./txn-user-edit";

type SyncTxn = {
  transaction_id: string;
  account_id: string;
  pending: boolean;
  pending_transaction_id?: string | null;
  date: string;
  authorized_date?: string | null;
  authorized_datetime?: string | null;
  datetime?: string | null;
  name: string;
  merchant_name?: string | null;
  amount: number;
  iso_currency_code?: string | null;
  personal_finance_category?: { primary?: string | null; detailed?: string | null } | null;
};

function asSyncTxn(txn: Transaction): SyncTxn {
  return {
    transaction_id: txn.transaction_id,
    account_id: txn.account_id,
    pending: txn.pending,
    pending_transaction_id: txn.pending_transaction_id,
    date: txn.date,
    authorized_date: txn.authorized_date,
    authorized_datetime: txn.authorized_datetime,
    datetime: txn.datetime,
    name: txn.name,
    merchant_name: txn.merchant_name,
    amount: txn.amount,
    iso_currency_code: txn.iso_currency_code,
    personal_finance_category: txn.personal_finance_category,
  };
}

function userFieldsOf(row: TxnUserFields): TxnUserFields {
  return {
    userCategory: row.userCategory ?? null,
    userMerchant: row.userMerchant ?? null,
    memo: row.memo ?? null,
  };
}

function asTransfer(txn: SyncTxn) {
  const primary = txn.personal_finance_category?.primary ?? "";
  const detailed = txn.personal_finance_category?.detailed ?? "";
  if (TRANSFER_CATEGORIES.has(primary)) return true;
  if (detailed.includes("TRANSFER") || detailed.includes("ACCOUNT_TRANSFER")) return true;
  return false;
}

function asCcPayment(txn: SyncTxn) {
  const detailed = txn.personal_finance_category?.detailed ?? "";
  const primary = txn.personal_finance_category?.primary ?? "";
  const blob = `${txn.name ?? ""} ${txn.merchant_name ?? ""}`.toLowerCase();
  if (detailed.includes("CREDIT_CARD_PAYMENT")) return true;
  if (primary === "LOAN_PAYMENTS" && /credit card/i.test(blob)) return true;
  if (/credit card payment|cc payment/.test(blob)) return true;
  return false;
}

async function upsertAccounts(
  itemDbId: string,
  accounts: AccountBase[],
  defaultOwner: string,
) {
  for (const a of accounts) {
    const hausType = mapPlaidToHausType(a.type, a.subtype ?? null);
    const existing = await prisma.account.findUnique({
      where: { plaidAccountId: a.account_id },
    });
    const current = plaidCurrentBalance(a.type, a.balances);
    await prisma.account.upsert({
      where: { plaidAccountId: a.account_id },
      create: {
        plaidAccountId: a.account_id,
        itemId: itemDbId,
        name: a.name,
        officialName: a.official_name ?? undefined,
        mask: a.mask ?? undefined,
        type: a.type,
        subtype: a.subtype ?? undefined,
        hausType,
        owner: defaultOwner,
        isRetirement: isRetirementType(hausType),
        retirementKind: retirementKindFromHaus(hausType),
        currentBalance: current ?? undefined,
        availableBalance: a.balances.available ?? undefined,
        limitAmount: a.balances.limit ?? undefined,
        isoCurrency: a.balances.iso_currency_code ?? "USD",
        lastSyncedAt: new Date(),
      },
      update: {
        name: a.name,
        officialName: a.official_name ?? undefined,
        mask: a.mask ?? undefined,
        type: a.type,
        subtype: a.subtype ?? undefined,
        // A type set by hand on Connections is kept; only Plaid's own mapping is refreshed.
        hausType: retainedHausType(existing, hausType),
        isRetirement: existing?.isRetirement || isRetirementType(hausType),
        retirementKind: existing?.retirementKind ?? retirementKindFromHaus(hausType),
        previousBalance: existing?.currentBalance ?? undefined,
        currentBalance: current ?? undefined,
        availableBalance: a.balances.available ?? undefined,
        limitAmount: a.balances.limit ?? undefined,
        isoCurrency: a.balances.iso_currency_code ?? "USD",
        lastSyncedAt: new Date(),
      },
    });

    if (current != null) {
      const day = startOfDay();
      await prisma.balanceSnapshot.upsert({
        where: {
          accountId_date: {
            accountId: (await prisma.account.findUniqueOrThrow({
              where: { plaidAccountId: a.account_id },
            })).id,
            date: day,
          },
        },
        create: {
          accountId: (await prisma.account.findUniqueOrThrow({
            where: { plaidAccountId: a.account_id },
          })).id,
          date: day,
          current,
          available: a.balances.available ?? undefined,
        },
        update: {
          current,
          available: a.balances.available ?? undefined,
        },
      });
    }
  }
}

/**
 * Upsert one sync page. A posted transaction often arrives under a new id while the
 * pending id shows up in `removed` (sometimes on a later page or a later sync).
 * Household category, merchant, note, and budget-exclusion edits are copied onto the posted row.
 * SavedTxn rows are not deleted here.
 */
export async function applyPlaidTransactionChanges(
  accountIdsByPlaid: Map<string, string>,
  batch: {
    added: SyncTxn[];
    modified: SyncTxn[];
    removed: { transaction_id: string }[];
  },
  migratedPendingIds: Set<string>,
): Promise<string[]> {
  const posted: string[] = [];

  for (const txn of [...batch.added, ...batch.modified]) {
    const accountId = accountIdsByPlaid.get(txn.account_id);
    if (!accountId) continue;
    const existing = await prisma.txn.findUnique({
      where: { plaidTransactionId: txn.transaction_id },
    });
    let fallback: TxnUserFields | null = null;
    if (!existing && txn.pending_transaction_id) {
      const pending = await prisma.txn.findUnique({
        where: { plaidTransactionId: txn.pending_transaction_id },
      });
      fallback = pending ? userFieldsOf(pending) : await readTxnUserEdit(txn.pending_transaction_id);
      // Only when this posted row is new. A later sync of the same charge must not undo a choice
      // the household made after it posted.
      await moveBudgetExcluded(txn.pending_transaction_id, txn.transaction_id);
    }
    const kept = preservedUserFields(existing ? userFieldsOf(existing) : null, fallback);
    const data = {
      accountId,
      date: storedDate(txn),
      authorizedDate: txn.authorized_date ? new Date(txn.authorized_date) : null,
      name: txn.name,
      merchantName: txn.merchant_name ?? null,
      amount: txn.amount,
      pending: txn.pending,
      categoryPrimary: txn.personal_finance_category?.primary ?? null,
      categoryDetailed: txn.personal_finance_category?.detailed ?? null,
      userCategory: kept.userCategory,
      userMerchant: kept.userMerchant,
      memo: kept.memo,
      isoCurrency: txn.iso_currency_code ?? "USD",
      isTransfer: asTransfer(txn),
      isCcPayment: asCcPayment(txn),
    };
    await prisma.txn.upsert({
      where: { plaidTransactionId: txn.transaction_id },
      create: { plaidTransactionId: txn.transaction_id, ...data },
      update: data,
    });
    if (txn.pending_transaction_id) {
      migratedPendingIds.add(txn.pending_transaction_id);
      await deleteTxnUserEdit(txn.pending_transaction_id);
    }
    if (!txn.pending) posted.push(txn.transaction_id);
  }

  for (const r of batch.removed) {
    if (!migratedPendingIds.has(r.transaction_id)) {
      const doomed = await prisma.txn.findUnique({
        where: { plaidTransactionId: r.transaction_id },
      });
      if (doomed && hasTxnUserFields(doomed)) await stashTxnUserEdit(r.transaction_id, userFieldsOf(doomed));
    }
    await prisma.txn.deleteMany({ where: { plaidTransactionId: r.transaction_id } });
  }

  return posted;
}

async function syncTransactions(accessToken: string, itemDbId: string, cursor: string | null) {
  const plaid = getPlaidClient();
  const posted = new Set<string>();
  const accountMap = new Map(
    (
      await prisma.account.findMany({
        where: { itemId: itemDbId },
        select: { id: true, plaidAccountId: true },
      })
    ).map((a) => [a.plaidAccountId, a.id]),
  );

  // Pending ids Plaid has already replaced in this sync. Their edits live on the posted row.
  const migratedPendingIds = new Set<string>();

  // Restarts from the saved cursor if Plaid says the data changed mid-walk; retries rate limits.
  const next = await walkTransactionSync(
    async (c) =>
      (await plaid.transactionsSync({ access_token: accessToken, cursor: c, count: 500 })).data,
    async ({ added, modified, removed }) => {
      const pagePosted = await applyPlaidTransactionChanges(
        accountMap,
        { added: added.map(asSyncTxn), modified: modified.map(asSyncTxn), removed },
        migratedPendingIds,
      );
      for (const id of pagePosted) posted.add(id);
    },
    cursor,
  );

  await prisma.plaidItem.update({
    where: { id: itemDbId },
    data: { transactionsCursor: next || null },
  });
  try {
    // The sync feed often has only the posted day. The last two weeks still carry the time the charge was made.
    await alignRecentChargeDays(accessToken);
  } catch {
    // The pages also prefer an earlier authorized day. A miss here does not fail the sync.
  }
  const ruled = await applyMatchedMerchantRules();
  await archiveTransactions({ id: ruled, plaidTransactionId: [...posted] });
}

/** The day the charge counts on, stored at UTC midnight so every page reads one calendar day. */
function storedDate(txn: SyncTxn) {
  const day = chargeDay({
    date: txn.date,
    authorizedDate: txn.authorized_date,
    authorizedDatetime: txn.authorized_datetime,
    datetime: txn.datetime,
  });
  return new Date(`${day}T00:00:00Z`);
}

/**
 * Move a stored charge back to the day it was authorized when that day is earlier than the day it posted.
 * Then reread the last two weeks, where a real timestamp can fall on the previous evening while both dates say today.
 */
export async function alignRecentChargeDays(accessToken: string) {
  const moved = new Set<string>();
  const rows = await prisma.txn.findMany({
    select: { id: true, date: true, authorizedDate: true, pending: true },
  });
  for (const row of rows) {
    const next = dayKey(storedChargeDay(row.date, row.authorizedDate));
    if (next === dayKey(row.date)) continue;
    await prisma.txn.update({ where: { id: row.id }, data: { date: new Date(`${next}T00:00:00Z`) } });
    if (!row.pending) moved.add(row.id);
  }

  const end = new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - 14);
  const plaid = getPlaidClient();
  let offset = 0;
  let total = Infinity;
  while (offset < total && offset < 2000) {
    const res = await withPlaidRetry(() =>
      plaid.transactionsGet({
        access_token: accessToken,
        start_date: localDayKey(start),
        end_date: localDayKey(end),
        options: { count: 500, offset },
      }),
    );
    total = res.data.total_transactions;
    const page = res.data.transactions;
    for (const txn of page) {
      const day = chargeDay({
        date: txn.date,
        authorizedDate: txn.authorized_date,
        authorizedDatetime: txn.authorized_datetime,
        datetime: txn.datetime,
      });
      const existing = await prisma.txn.findUnique({
        where: { plaidTransactionId: txn.transaction_id },
        select: { id: true, date: true, pending: true },
      });
      if (!existing || dayKey(existing.date) === day) continue;
      await prisma.txn.update({ where: { id: existing.id }, data: { date: new Date(`${day}T00:00:00Z`) } });
      if (!existing.pending) moved.add(existing.id);
    }
    offset += page.length;
    if (!page.length) break;
  }
  if (moved.size) await archiveTransactions({ id: [...moved] });
}

/** Fill a category only when the user has not chosen one, using the matched or unmatched rule. */
async function applyMatchedMerchantRules() {
  clearCardPaymentCache();
  const updated: string[] = [];
  const [flags, rules, txns] = await Promise.all([
    loadCardPaymentFlags(),
    prisma.merchantRule.findMany(),
    prisma.txn.findMany({
      select: { id: true, name: true, merchantName: true, userCategory: true },
    }),
  ]);
  for (const rule of rules) {
    if (!rule.category && !rule.displayName) continue;
    const matched = ruleKeyIsMatched(rule.merchantKey);
    const base = ruleKeyBase(rule.merchantKey);
    const ids = txns
      .filter((t) => {
        if (t.userCategory) return false;
        if (normalizeMerchantKey(t.merchantName || t.name) !== base) return false;
        return flags.paired.has(t.id) === matched;
      })
      .map((t) => t.id);
    if (!ids.length) continue;
    updated.push(...ids);
    await prisma.txn.updateMany({
      where: { id: { in: ids } },
      data: {
        userCategory: rule.category ?? undefined,
        userMerchant: rule.displayName ?? undefined,
      },
    });
  }
  return updated;
}

async function upsertSecurity(s: {
  security_id: string;
  ticker_symbol?: string | null;
  name?: string | null;
  type?: string | null;
  close_price?: number | null;
  close_price_as_of?: string | null;
}) {
  return prisma.security.upsert({
    where: { plaidSecurityId: s.security_id },
    create: {
      plaidSecurityId: s.security_id,
      symbol: s.ticker_symbol ?? undefined,
      name: s.name ?? s.ticker_symbol ?? "Unknown",
      type: s.type ?? undefined,
      closePrice: s.close_price ?? undefined,
      closePriceAsOf: s.close_price_as_of ? new Date(s.close_price_as_of) : undefined,
    },
    update: {
      symbol: s.ticker_symbol ?? undefined,
      name: s.name ?? s.ticker_symbol ?? "Unknown",
      type: s.type ?? undefined,
      closePrice: s.close_price ?? undefined,
      closePriceAsOf: s.close_price_as_of ? new Date(s.close_price_as_of) : undefined,
    },
  });
}

async function syncInvestments(accessToken: string, itemDbId: string) {
  const plaid = getPlaidClient();
  const accountMap = new Map(
    (
      await prisma.account.findMany({
        where: { itemId: itemDbId },
        select: { id: true, plaidAccountId: true },
      })
    ).map((a) => [a.plaidAccountId, a.id]),
  );

  let holdingsRes: InvestmentsHoldingsGetResponse | null = null;
  try {
    holdingsRes = (
      await withPlaidRetry(() => plaid.investmentsHoldingsGet({ access_token: accessToken }))
    ).data;
  } catch (e) {
    const err = plaidErr(e);
    if (SOFT_PLAID_CODES.has(err.code)) return null;
    throw e;
  }

  for (const s of holdingsRes.securities ?? []) {
    await upsertSecurity(s);
  }

  const seen = new Set<string>();
  for (const h of holdingsRes.holdings ?? []) {
    const accountId = accountMap.get(h.account_id);
    if (!accountId) continue;
    const sec = h.security_id
      ? await prisma.security.findUnique({ where: { plaidSecurityId: h.security_id } })
      : null;
    const sourceKey = `${accountId}:${h.security_id || "none"}:${sec?.symbol || ""}:${sec?.name || h.security_id}`;
    seen.add(sourceKey);
    await prisma.holding.upsert({
      where: { sourceKey },
      create: {
        sourceKey,
        accountId,
        securityId: sec?.id,
        symbol: sec?.symbol,
        name: sec?.name ?? "Holding",
        type: sec?.type,
        quantity: h.quantity,
        costBasis: h.cost_basis ?? undefined,
        institutionValue: h.institution_value ?? undefined,
        institutionPrice: h.institution_price ?? undefined,
      },
      update: {
        securityId: sec?.id,
        symbol: sec?.symbol,
        name: sec?.name ?? "Holding",
        type: sec?.type,
        quantity: h.quantity,
        costBasis: h.cost_basis ?? undefined,
        institutionValue: h.institution_value ?? undefined,
        institutionPrice: h.institution_price ?? undefined,
      },
    });
  }

  const existing = await prisma.holding.findMany({
    where: { account: { itemId: itemDbId } },
    select: { id: true, sourceKey: true },
  });
  const stale = existing.filter((h) => !seen.has(h.sourceKey)).map((h) => h.id);
  if (stale.length) await prisma.holding.deleteMany({ where: { id: { in: stale } } });

  const startDate = "2015-01-01";
  const endDate = new Date().toISOString().slice(0, 10);
  let offset = 0;
  const count = 500;
  let total = Infinity;
  try {
    while (offset < total) {
      const res = await withPlaidRetry(() =>
        plaid.investmentsTransactionsGet({
          access_token: accessToken,
          start_date: startDate,
          end_date: endDate,
          options: { count, offset },
        }),
      );
      total = res.data.total_investment_transactions;
      for (const s of res.data.securities ?? []) {
        await upsertSecurity(s);
      }
      for (const t of res.data.investment_transactions ?? []) {
        const accountId = accountMap.get(t.account_id);
        if (!accountId) continue;
        const sec = t.security_id
          ? await prisma.security.findUnique({ where: { plaidSecurityId: t.security_id } })
          : null;
        await prisma.investmentTxn.upsert({
          where: { plaidInvestmentTxnId: t.investment_transaction_id },
          create: {
            plaidInvestmentTxnId: t.investment_transaction_id,
            accountId,
            securityId: sec?.id,
            date: new Date(t.date),
            name: t.name,
            type: t.type,
            subtype: t.subtype ?? undefined,
            quantity: t.quantity ?? undefined,
            amount: t.amount,
            price: t.price ?? undefined,
            fees: t.fees ?? undefined,
            isoCurrency: t.iso_currency_code ?? "USD",
          },
          update: {
            accountId,
            securityId: sec?.id,
            date: new Date(t.date),
            name: t.name,
            type: t.type,
            subtype: t.subtype ?? undefined,
            quantity: t.quantity ?? undefined,
            amount: t.amount,
            price: t.price ?? undefined,
            fees: t.fees ?? undefined,
          },
        });
      }
      offset += count;
    }
  } catch (e) {
    const err = plaidErr(e);
    if (SOFT_PLAID_CODES.has(err.code)) return null;
    throw e;
  }
  return null;
}

async function syncLiabilities(accessToken: string, itemDbId: string) {
  const plaid = getPlaidClient();
  try {
    const res = await withPlaidRetry(() => plaid.liabilitiesGet({ access_token: accessToken }));
    const liab = res.data.liabilities;
    if (!liab) return null;
    const byPlaid = new Map(
      (
        await prisma.account.findMany({
          where: { itemId: itemDbId },
          select: { id: true, plaidAccountId: true },
        })
      ).map((a) => [a.plaidAccountId, a.id]),
    );

    for (const c of liab.credit ?? []) {
      const id = byPlaid.get(c.account_id ?? "");
      if (!id) continue;
      await prisma.account.update({
        where: { id },
        data: {
          interestRate: c.aprs?.[0]?.apr_percentage ?? undefined,
          limitAmount: c.is_overdue == null ? undefined : undefined,
          liabilityJson: JSON.stringify(c),
        },
      });
    }
    for (const m of liab.mortgage ?? []) {
      const id = byPlaid.get(m.account_id ?? "");
      if (!id) continue;
      await prisma.account.update({
        where: { id },
        data: {
          interestRate: m.interest_rate?.percentage ?? undefined,
          liabilityJson: JSON.stringify(m),
        },
      });
    }
    for (const s of liab.student ?? []) {
      const id = byPlaid.get(s.account_id ?? "");
      if (!id) continue;
      await prisma.account.update({
        where: { id },
        data: {
          interestRate: s.interest_rate_percentage ?? undefined,
          liabilityJson: JSON.stringify(s),
        },
      });
    }
    return null;
  } catch (e) {
    const err = plaidErr(e);
    if (SOFT_PLAID_CODES.has(err.code)) return null;
    throw e;
  }
}

export async function snapshotNetWorth() {
  const accounts = await prisma.account.findMany();
  const properties = await prisma.property.findMany();
  const vehicles = await prisma.vehicle.findMany();
  const manuals = await prisma.manualAccount.findMany();
  const cryptos = await loadCryptoLots();
  const stockManualsAll = await prisma.manualHolding.findMany({ where: { kind: "security" } });
  const day = startOfDay();
  const filters: OwnerFilter[] = ["all", "a", "b", "children"];

  for (const filter of filters) {
    const accs = accounts.filter((a) => matchesOwner(a.owner, filter));
    const props = properties.filter((p) => matchesOwner(p.owner, filter));
    const vehs = vehicles.filter((v) => matchesOwner(v.owner, filter));
    const mans = manuals.filter((m) => matchesOwner(m.owner, filter));

    let cash = 0;
    let investments = 0;
    let liabilities = 0;
    let otherAssets = 0;
    for (const a of accs) {
      const bal = a.currentBalance ?? 0;
      const plaidType = (a.type || "").toLowerCase();
      const asLiability =
        ["credit_card", "mortgage", "installment", "other_liability"].includes(a.hausType) ||
        plaidType === "credit" ||
        plaidType === "loan";
      if (
        (a.hausType === "checking" || a.hausType === "savings" || a.hausType === "cash_management") &&
        !asLiability
      ) {
        cash += bal;
      } else if (asLiability) {
        liabilities += Math.abs(bal);
      } else if (
        ["brokerage", "robo", "ira", "roth", "401k", "403b", "hsa", "529", "custodial", "trump"].includes(a.hausType)
      ) {
        investments += bal;
      } else {
        otherAssets += bal;
      }
    }
    for (const m of mans) {
      if (["529", "custodial", "trump", "hsa", "ira", "roth", "401k", "403b"].includes(m.hausType)) {
        investments += m.balance;
      } else otherAssets += m.balance;
    }
    const coins = cryptos.filter((c) => matchesOwner(c.owner, filter));
    for (const c of coins) {
      investments += lotValue(c);
    }
    for (const h of stockManualsAll.filter((row) => matchesOwner(row.owner, filter))) {
      investments += h.coingeckoId === FIXED_USD_ID ? (h.quotePrice ?? 0) : (h.quotePrice ?? 0) * h.quantity;
    }
    const realEstate = props.reduce((s, p) => s + p.estimate, 0);
    const vehicleTotal = vehs.reduce((s, v) => s + v.estimate, 0);
    for (const p of props) {
      if (!p.mortgageAccountId) liabilities += propertyDebt(p, accs);
    }
    for (const v of vehs) {
      if (!v.loanAccountId) liabilities += vehicleDebt(v, accs);
    }
    const netWorth = cash + investments + realEstate + vehicleTotal + otherAssets - liabilities;

    await prisma.netWorthSnapshot.upsert({
      where: { date_ownerKey: { date: day, ownerKey: filter } },
      create: {
        date: day,
        ownerKey: filter,
        cash,
        investments,
        realEstate,
        vehicles: vehicleTotal,
        otherAssets,
        liabilities,
        netWorth,
      },
      update: {
        cash,
        investments,
        realEstate,
        vehicles: vehicleTotal,
        otherAssets,
        liabilities,
        netWorth,
      },
    });
  }
}

export async function syncPlaidItem(itemDbId: string) {
  const item = await prisma.plaidItem.findUnique({ where: { id: itemDbId } });
  if (!item) throw new Error("Item not found");
  let accessToken: string;
  try {
    accessToken = plaidAccessToken(item);
  } catch (e) {
    const message = e instanceof Error ? e.message : "Cannot decrypt Plaid token.";
    await prisma.plaidItem.update({
      where: { id: item.id },
      data: { status: "error", errorCode: "TOKEN_DECRYPT_FAILED", errorMessage: message },
    });
    return { status: "error", errors: [message] };
  }
  const plaid = getPlaidClient();
  const errors: string[] = [];
  let status = "good";
  let errorCode: string | null = null;

  try {
    const accountsRes = await plaid.accountsGet({ access_token: accessToken });
    await upsertAccounts(item.id, accountsRes.data.accounts, item.defaultOwner);
    if (!item.institutionName && accountsRes.data.item.institution_id) {
      try {
        const inst = await plaid.institutionsGetById({
          institution_id: accountsRes.data.item.institution_id,
          country_codes: ["US"] as never,
        });
        await prisma.plaidItem.update({
          where: { id: item.id },
          data: {
            institutionId: inst.data.institution.institution_id,
            institutionName: inst.data.institution.name,
          },
        });
      } catch {
        /* institution lookup is optional */
      }
    }
  } catch (e) {
    const err = plaidErr(e);
    errorCode = err.code;
    errors.push(`Accounts: ${err.message}`);
    if (err.code === "ITEM_LOGIN_REQUIRED") status = "relink";
    else status = "error";
  }

  // One code per failure so Connections can say what happened; login-required wins.
  const note = (err: { code: string }) => {
    if (err.code === "ITEM_LOGIN_REQUIRED") {
      status = "relink";
      errorCode = err.code;
    } else if (!errorCode) errorCode = err.code;
  };
  // A login-required item fails every product the same way, so stop early.
  const live = () => status !== "relink";

  if (live()) {
    try {
      await syncTransactions(accessToken, item.id, item.transactionsCursor);
    } catch (e) {
      const err = plaidErr(e);
      if (SOFT_PLAID_CODES.has(err.code)) {
        /* brokerage-only items often have no transactions product */
      } else {
        note(err);
        errors.push(`Transactions: ${err.message}`);
      }
    }
  }

  if (live()) {
    try {
      const msg = await syncInvestments(accessToken, item.id);
      if (msg) errors.push(`Investments (partial): ${msg}`);
      await archiveEquityEvents();
    } catch (e) {
      const err = plaidErr(e);
      note(err);
      errors.push(`Investments: ${err.message}`);
    }
  }

  if (live()) {
    try {
      const msg = await syncLiabilities(accessToken, item.id);
      if (msg) errors.push(`Liabilities (partial): ${msg}`);
    } catch (e) {
      const err = plaidErr(e);
      note(err);
      errors.push(`Liabilities: ${err.message}`);
    }
  }

  await prisma.plaidItem.update({
    where: { id: item.id },
    data: {
      lastSyncedAt: new Date(),
      status: status === "good" && errors.length ? "error" : status,
      errorCode,
      errorMessage: errors.length ? errors.join(" · ") : null,
    },
  });

  await snapshotNetWorth();
  return { status, errors };
}

const syncing = globalThis as unknown as { hausSyncAll?: ReturnType<typeof syncEveryItem> };

/**
 * Syncs every connection. A sync already running (Refresh all pressed twice, or the hourly check meeting a press)
 * is joined rather than started again, so no bank is fetched twice at once.
 */
export function syncAllItems() {
  if (!syncing.hausSyncAll) {
    syncing.hausSyncAll = syncEveryItem().finally(() => {
      syncing.hausSyncAll = undefined;
    });
  }
  return syncing.hausSyncAll;
}

async function syncEveryItem() {
  const items = await prisma.plaidItem.findMany();
  const results = [];
  for (const item of items) {
    try {
      const r = await syncPlaidItem(item.id);
      results.push({ id: item.id, ...r });
    } catch (e) {
      const err = plaidErr(e);
      await prisma.plaidItem.update({
        where: { id: item.id },
        data: {
          status: err.code === "ITEM_LOGIN_REQUIRED" ? "relink" : "error",
          errorCode: err.code,
          errorMessage: err.message,
        },
      });
      results.push({ id: item.id, status: "error", errors: [err.message] });
    }
  }
  try {
    await enrichHoldingsQuotes();
  } catch {
    /* quotes are optional */
  }
  await snapshotNetWorth();
  try {
    // New charges are on the ledger now. Recurring detection reads that ledger, including a merchant name that shifted.
    const { getReports } = await import("./queries");
    await getReports("all");
  } catch {
    // The page runs the same detection when it loads. A miss here does not fail the sync.
  }
  return results;
}
