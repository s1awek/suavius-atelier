/**
 * Store-wide sales switch.
 *
 * While SALES_PAUSED is true the site works as a catalogue only: no prices, no cart,
 * no add-to-cart, no stock alerts, no payment badges, no Offer in the structured data,
 * and the checkout API refuses new sessions (a cart left in a visitor's browser from
 * before the pause cannot reach Stripe). Every page shows SALES_PAUSED_NOTICE.
 *
 * Paused 2026-10-21 by the owner's decision: physical products are on hold (no time to
 * fulfil them, and a first physical sale abroad brings paperwork). The same day the Etsy
 * listings of the physical shop were deactivated. To reopen: set this to false, push to
 * main (Vercel deploys it), check a product page on the live site.
 */
export const SALES_PAUSED = true

/** Visitor-facing line. Plain hyphens only, no long dashes or arrows. */
export const SALES_PAUSED_NOTICE =
  'Our shop is closed for now and orders are paused. You are welcome to browse the collection.'

/** Bespoke page: commissions are paused together with the shop. */
export const COMMISSIONS_PAUSED_NOTICE =
  'We are not taking commissions for now. The pieces on this page show what we have made.'
