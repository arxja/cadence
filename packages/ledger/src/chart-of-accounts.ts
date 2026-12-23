export const STANDARD_ACCOUNTS = {
  ACCOUNTS_RECEIVABLE: { code: '1100', name: 'Accounts Receivable', type: 'asset' },
  CASH: { code: '1000', name: 'Cash (Clearing)', type: 'asset' },
  CUSTOMER_CREDIT: { code: '2100', name: 'Customer Credit Liability', type: 'liability' },
  REVENUE: { code: '4000', name: 'Revenue', type: 'revenue' },
  BAD_DEBT: { code: '5000', name: 'Bad Debt', type: 'expense' },
} as const
