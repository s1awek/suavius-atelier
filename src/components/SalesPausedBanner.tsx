import { SALES_PAUSED, SALES_PAUSED_NOTICE } from '@/lib/sales'

export function SalesPausedBanner() {
  if (!SALES_PAUSED) return null

  return (
    <div
      role="status"
      className="bg-dark text-warm text-center text-xs sm:text-sm tracking-wide py-2 px-4"
    >
      {SALES_PAUSED_NOTICE}
    </div>
  )
}
