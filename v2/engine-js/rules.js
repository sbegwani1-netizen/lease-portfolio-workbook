/* Reference data, generated from backend/app/services/rules.py and security.py. */
// ledger role: [default GL code, name, statement group]
export const ACCOUNTS = {
  ROU_GROSS: ["120500", "Right-of-use assets - gross block", "ROU"],
  ROU_ACCDEP: ["120590", "Right-of-use assets - accumulated depreciation", "ROU"],
  ROU_ACCIMP: ["120595", "Right-of-use assets - accumulated impairment", "ROU"],
  LEASE_LIAB: ["230100", "Lease liabilities", "LIABILITY"],
  DEPOSIT: ["131200", "Security deposits (amortised cost)", "DEPOSIT"],
  DEPOSIT_ECL: ["131290", "Security deposits - loss allowance", "DEPOSIT"],
  PREPAID: ["141100", "Advance rent before commencement", "ADVANCE"],
  RENT_EQ: ["141150", "Prepaid / accrued rent on exempt leases", "ADVANCE"],
  RESTORATION_PROV: ["235100", "Provision for store restoration", "PROVISION"],
  RENT_PAYABLE: ["210400", "Landlord payable / advance rent (clearing)", "CLEARING"],
  BANK: ["110100", "Bank", "CASH"],
  GST_ITC: ["142100", "GST input tax credit", "TAX"],
  GST_RCM_PAYABLE: ["213200", "GST payable under reverse charge", "TAX"],
  TDS_PAYABLE: ["213100", "TDS payable on rent", "TAX"],
  MIGRATION_CLEARING: ["399900", "Migration opening balance contra (existing GL balances)", "CONTRA"],
  DEP_EXP: ["520100", "Depreciation on right-of-use assets", "PL"],
  INT_EXP: ["530100", "Interest on lease liabilities", "PL"],
  INT_INC_DEP: ["430200", "Interest income on security deposits", "PL"],
  UNWIND_EXP: ["530200", "Unwinding of discount on restoration provision", "PL"],
  RENT_ST: ["510310", "Rent - short-term leases", "PL"],
  RENT_LV: ["510320", "Rent - low-value assets", "PL"],
  RENT_VAR: ["510330", "Rent - variable (turnover) payments", "PL"],
  CAM_EXP: ["510400", "Common area maintenance", "PL"],
  GST_EXP: ["510500", "GST on rent - credit not available", "PL"],
  GAIN_LOSS: ["440100", "(Gain) / loss on lease modification and termination", "PL"],
  DEPOSIT_GAIN: ["440200", "(Gain) / loss on security deposits", "PL"],
  IMPAIRMENT_LOSS: ["520200", "Impairment of right-of-use assets", "PL"],
  ECL_EXP: ["520300", "Expected credit loss on security deposits", "PL"],
};
export const PL_ROLES = Object.keys(ACCOUNTS).filter(k => ACCOUNTS[k][2] === "PL");
export const LEASE_COST = ["DEP_EXP", "INT_EXP", "RENT_ST", "RENT_LV", "RENT_VAR", "GAIN_LOSS", "IMPAIRMENT_LOSS"];
export const MTYPES = {
  OPENING: "Opening balances migrated",
  INITIAL_LIABILITY: "New leases - lease liability",
  INITIAL_PREPAID: "Advance rent transferred to ROU",
  INITIAL_DIRECT_COST: "Initial direct costs",
  INITIAL_INCENTIVE: "Lease incentives received",
  INITIAL_RESTORATION: "Restoration cost capitalised",
  INITIAL_DAY1_PAYMENT: "Rent paid on commencement date",
  DEPOSIT_PAID: "Security deposit paid",
  INTEREST: "Interest accrued on lease liability",
  DEPRECIATION: "Depreciation for the period",
  DEPOSIT_INCOME: "Interest income on deposit",
  DEPOSIT_COUPON: "Contractual interest received on deposit",
  RESTORATION_UNWIND: "Unwinding of restoration provision",
  EXEMPT_EXPENSE: "Straight-line rent on exempt lease",
  EXEMPT_RENT_DUE: "Rent due on exempt lease",
  LEASE_PAYMENT: "Lease payment due",
  VARIABLE_RENT: "Variable rent",
  CAM: "Common area maintenance",
  GST: "GST on rent",
  TDS: "TDS on rent",
  SETTLEMENT: "Payment to landlord",
  ADVANCE_PAID: "Advance rent paid",
  PREPAID_TRANSFER: "Advance rent transferred",
  REMEASURE_MOD: "Lease modification",
  REMEASURE_TERM: "Lease term reassessment",
  REMEASURE_INDEX: "Index-linked rent change",
  RESTORATION_REMEASURE: "Restoration estimate revised",
  PARTIAL_TERMINATION: "Partial termination",
  TERMINATION: "Lease terminated",
  EXPIRY: "Lease expired",
  RESTORATION_RELEASE: "Restoration provision released",
  RESTORATION_SETTLED: "Restoration settled",
  IMPAIRMENT: "Impairment recognised",
  IMPAIRMENT_REVERSAL: "Impairment reversed",
  DEPOSIT_REFUND: "Security deposit refunded",
  DEPOSIT_ADJUST_RENT: "Deposit adjusted against rent",
  DEPOSIT_FORFEIT: "Deposit forfeited",
  DEPOSIT_REVISED: "Deposit recovery date revised",
  ECL_MOVEMENT: "Expected credit loss movement",
};
export const EVENT_GUIDE = {
  RENT_REVISION: ["Rent renegotiated", "Modification, not a separate lease", "Ind AS 116.45, 46(b)", true],
  CONCESSION: ["Rental concession", "Modification unless the original contract gave the right", "Ind AS 116.45, 46(b)", true],
  MODIFICATION: ["Other change in terms", "Modification, not a separate lease", "Ind AS 116.45, 46(b)", true],
  EXTENSION: ["Lease extended or renewed by agreement", "Modification extending the term", "Ind AS 116.45, 46(b)", true],
  TERM_REASSESS: ["Lease term reassessed (option judgement changed)", "Reassessment, not a modification", "Ind AS 116.20-21, 40(a), 41", true],
  INDEX_CHANGE: ["Index or rate-linked rent change", "Remeasure at the unchanged discount rate", "Ind AS 116.42(b), 43", false],
  SCOPE_DECREASE: ["Area surrendered or term shortened by agreement", "Partial termination; gain or loss in profit or loss", "Ind AS 116.45, 46(a)", true],
  TERMINATION: ["Lease terminated in full", "Derecognise the asset and liability; difference to profit or loss", "Ind AS 116.46(a)", false],
  STORE_CLOSED: ["Store closed, lease still in force", "No derecognition. Consider impairment and useful life", "Ind AS 36.12(f), Ind AS 116.32-33", false],
  ABANDONMENT: ["Premises to be abandoned", "Shorten the asset's useful life to the cease-use date", "Ind AS 116.31-32; Ind AS 16.51, 56-57", false],
  IMPAIRMENT: ["Impairment of ROU asset", "Recoverable amount below carrying amount", "Ind AS 116.33; Ind AS 36.59-63", false],
  IMPAIRMENT_REVERSAL: ["Reversal of impairment", "Capped at the amount had no impairment been recognised", "Ind AS 36.110-119", false],
  RESTORATION_REVISE: ["Restoration estimate revised", "Change in provision adjusts the ROU asset", "Ind AS 16 Appendix A; Ind AS 37.59", false],
  RESTORATION_SETTLE: ["Restoration work paid", "Provision used; difference to profit or loss", "Ind AS 37.61", false],
  DEPOSIT_ADD: ["Additional security deposit", "New financial asset at fair value", "Ind AS 109.5.1.1", false],
  DEPOSIT_REFUND: ["Security deposit refunded", "Derecognise the financial asset", "Ind AS 109.3.2.3", false],
  DEPOSIT_ADJUST_RENT: ["Deposit adjusted against rent", "Settle rent payable from the deposit", "Ind AS 109.3.2.3", false],
  DEPOSIT_FORFEIT: ["Deposit forfeited", "Write off the forfeited part", "Ind AS 109.5.4.4", false],
  DEPOSIT_REVISE: ["Deposit recovery date changed", "Recalculate at the original effective rate", "Ind AS 109.B5.4.6", false],
  DEPOSIT_ECL: ["Expected credit loss on deposit", "Set the closing loss allowance", "Ind AS 109.5.5.1-5.5.8", false],
};
export const DEFAULT_POLICY = {
  "convention": {
    "daycount": "ACT365",
    "rate_type": "EFFECTIVE",
    "current_method": "PRINCIPAL"
  },
  "short_term_classes": [
    "Buildings",
    "Equipment"
  ],
  "low_value_limit": 500000,
  "combine_cam": false,
  "deposit_diff_to": "ROU",
  "gst": {
    "rate": 18,
    "recoverable": true,
    "effective_from": "2017-07-01"
  },
  "tds": {
    "rate": 10,
    "monthly_threshold": 50000,
    "effective_from": "2025-04-01"
  },
  "ind_as_118_deposit_income": "Investing",
  "alert_days": {
    "expiry": 180,
    "lock_in": 90,
    "escalation": 60,
    "notice": 30
  }
};
export const USER_ROLES = {
  ADMIN: "Administrator",
  PREPARER: "Accounts executive (maker)",
  REVIEWER: "Finance controller (checker)",
  CFO: "CFO",
  AUDITOR: "Statutory auditor (read-only)",
};
export const CHECKLIST = [
  ["nature", "Ind AS 116.59(a)", "Nature of leasing activities", "The Company leases retail stores under agreements that typically run for {avg_term:.0f} years, many with fixed periodic escalations. At the reporting date it held {n_leases} recognised leases across {n_states} states."],
  ["variable", "Ind AS 116.59(b)(i), B49", "Variable lease payments", "{n_var} store leases include turnover-linked rent. Variable rent of {var} was recognised in profit or loss and is excluded from lease liabilities."],
  ["options", "Ind AS 116.59(b)(ii), B50", "Extension and termination options", "{n_opt} leases contain extension or termination options. The lease term includes optional periods only where management is reasonably certain. Management to describe the facts considered."],
  ["commit", "Ind AS 116.59(b)(iv)", "Leases not yet commenced", "Management to state committed leases that had not commenced at the reporting date. The system shows {n_notyet} approved or pending leases with later commencement dates."],
  ["exempt", "Ind AS 116.60", "Recognition exemptions used", "The Company applies the short-term and low-value exemptions. The related expense was {exempt}."],
  ["shortcommit", "Ind AS 116.55", "Short-term lease commitments", "Commitments for short-term leases at the reporting date were {st_commit}. Disclose if the portfolio is dissimilar to the expense recognised."],
  ["restrict", "Ind AS 116.59(c)", "Restrictions and covenants", "Management to describe restrictions or covenants imposed by leases, or state that none are material."],
  ["judge", "Ind AS 1.122 / Ind AS 8 as amended", "Significant judgements", "Lease term, incremental borrowing rate and expected recovery of security deposits are the significant judgements. The judgement register lists each lease-level conclusion."],
  ["impair", "Ind AS 36.126-134", "Impairment", "Impairment of {imp} was recognised on right-of-use assets. Management to describe the triggering events and the cash-generating units."],
  ["tax", "Ind AS 12.22A, 81(g)", "Deferred tax", "Deferred tax on lease liabilities and right-of-use assets is outside this system. The temporary difference at the reporting date is {tempdiff}; tax team to complete."],
  ["liquidity", "Ind AS 107.39, B11", "Liquidity risk narrative", "The maturity analysis is based on undiscounted contractual payments. Management to describe how liquidity risk is managed."],
];
const BEFORE_118 = {
  "standard": "Ind AS 1 and Schedule III, Division II",
  "note": "Applies to annual periods beginning before 1 April 2027",
  "map": {
    "DEP_EXP": "Depreciation and amortisation expense",
    "IMPAIRMENT_LOSS": "Depreciation, amortisation and impairment",
    "INT_EXP": "Finance costs",
    "UNWIND_EXP": "Finance costs",
    "INT_INC_DEP": "Other income",
    "RENT_ST": "Other expenses",
    "RENT_LV": "Other expenses",
    "RENT_VAR": "Other expenses",
    "CAM_EXP": "Other expenses",
    "GST_EXP": "Other expenses",
    "GAIN_LOSS": "Other income / Other expenses",
    "DEPOSIT_GAIN": "Other income / Other expenses",
    "ECL_EXP": "Other expenses"
  }
};
const FROM_118 = {
  "standard": "Ind AS 118",
  "note": "Notified 16 December 2026 for annual periods beginning on or after 1 April 2027; comparatives are re-presented",
  "map": {
    "DEP_EXP": "Operating",
    "IMPAIRMENT_LOSS": "Operating",
    "INT_EXP": "Financing",
    "UNWIND_EXP": "Financing",
    "INT_INC_DEP": "@INC@",
    "RENT_ST": "Operating",
    "RENT_LV": "Operating",
    "RENT_VAR": "Operating",
    "CAM_EXP": "Operating",
    "GST_EXP": "Operating",
    "GAIN_LOSS": "Operating",
    "DEPOSIT_GAIN": "@INC@",
    "ECL_EXP": "@INC@"
  }
};
// Effective-date presentation map for profit or loss.
export function presentation(fyStartDate, policy) {
  if (fyStartDate < "2027-04-01") return BEFORE_118;
  const income = policy.ind_as_118_deposit_income ?? "Investing";
  return { ...FROM_118, map: Object.fromEntries(Object.entries(FROM_118.map).map(([k, v]) => [k, v === "@INC@" ? income : v])) };
}
