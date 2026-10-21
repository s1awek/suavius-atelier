import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { draftMode } from 'next/headers'
import { applyRedirect } from '@/lib/redirects'
import { RichText } from '@payloadcms/richtext-lexical/react'
import type { Media, Product } from '@/payload-types'
import { getPayloadClient, formatPrice } from '@/lib/payload'
import { SALES_PAUSED, SALES_PAUSED_NOTICE } from '@/lib/sales'
import { ProductPurchasePanel } from '@/components/ProductPurchasePanel'
import type { PdpPersonalization } from '@/components/PersonalizationFields'
import { ProductGallery, type GalleryImage, type GalleryVideo } from '@/components/ProductGallery'
import { RelatedProducts } from '@/components/RelatedProducts'
import { Breadcrumbs, type Crumb } from '@/components/Breadcrumbs'
import { ShareButtons } from '@/components/ShareButtons'
import { ViewItemTracker } from '@/components/ViewItemTracker'
import { TrustShippingNote } from '@/components/TrustShippingNote'
import { ProductSpecs } from '@/components/ProductSpecs'
import { RegisterInterestDialog } from '@/components/RegisterInterestDialog'

type Params = { slug: string }

export const revalidate = 300

const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, '') || 'https://suaviusatelier.com'

// Prerender published products so they stay SSG (ISR via `revalidate`). Reading
// draftMode() then only forces dynamic rendering when the preview cookie is present.
export async function generateStaticParams() {
  const payload = await getPayloadClient()
  const result = await payload.find({
    collection: 'products',
    limit: 1000,
    depth: 0,
    // Only prerender published products; drafts stay on-demand (and 404 publicly).
    overrideAccess: false,
  })
  return result.docs.flatMap((p) => (p.slug ? [{ slug: p.slug }] : []))
}

async function fetchProduct(slug: string): Promise<Product | null> {
  const { isEnabled: draft } = await draftMode()
  const payload = await getPayloadClient()
  const result = await payload.find({
    collection: 'products',
    where: { slug: { equals: slug } },
    limit: 1,
    depth: 2,
    draft,
    overrideAccess: draft,
  })
  return result.docs[0] ?? null
}

async function fetchRelated(currentId: number, categoryId: number | null): Promise<Product[]> {
  if (!categoryId) return []
  const payload = await getPayloadClient()
  const result = await payload.find({
    collection: 'products',
    where: {
      and: [{ category: { equals: categoryId } }, { id: { not_equals: currentId } }],
    },
    limit: 4,
    depth: 1,
    // Related products are public: hide drafts (Local API defaults to overrideAccess: true).
    overrideAccess: false,
  })
  return result.docs
}

/**
 * Resolve a product's pinned personalization rows into the flat shape the client panel needs.
 * The relationship is populated at depth 2, so `option` is the full library doc; we apply the
 * per-product `required` / `priceModifierOverride` overrides here. Modifiers stay advisory —
 * the checkout recomputes them authoritatively (anti-tampering).
 */
function resolvePersonalizations(product: Product): PdpPersonalization[] {
  const rows = product.personalizations ?? []
  const out: PdpPersonalization[] = []
  for (const row of rows) {
    if (typeof row.option !== 'object' || row.option === null) continue
    const opt = row.option
    const base =
      typeof row.priceModifierOverride === 'number'
        ? row.priceModifierOverride
        : typeof opt.priceModifier === 'number'
          ? opt.priceModifier
          : 0
    out.push({
      optionId: opt.id,
      label: opt.label,
      inputType: opt.inputType,
      helpText: opt.helpText,
      maxChars: opt.maxChars,
      required: row.required ?? opt.defaultRequired ?? false,
      basePriceModifier: base,
      presentation: opt.presentation,
      choices: (opt.choices ?? []).map((c) => ({
        label: c.label,
        value: c.value,
        priceModifier: typeof c.priceModifier === 'number' ? c.priceModifier : 0,
      })),
      fileConfig: opt.fileConfig
        ? {
            allowedTypes: opt.fileConfig.allowedTypes ?? [],
            maxSizeMB: typeof opt.fileConfig.maxSizeMB === 'number' ? opt.fileConfig.maxSizeMB : 10,
            uploadInstructions: opt.fileConfig.uploadInstructions,
          }
        : null,
    })
  }
  return out
}

function fallbackDescription(product: Product): string {
  const materialLabel =
    product.material === 'pcb'
      ? 'hand-designed PCB'
      : product.material === 'wood'
        ? 'solid ash wood'
        : 'handcrafted'
  return `${product.title} - a ${materialLabel} piece from Suavius Atelier. Designed in Bielawa, made in small batches, shipped from Poland to anywhere in Europe.`
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { slug } = await params
  const product = await fetchProduct(slug)
  if (!product) return { title: 'Product not found' }
  const url = `${SITE_URL}/products/${product.slug}`
  const title = product.seoTitle ?? product.title
  const description = product.seoDescription ?? fallbackDescription(product)
  const brandedTitle = `${title} · Suavius Atelier`

  // Pinterest Rich Pins / product unfurls: price + availability. The canonical machine-readable
  // product data is the schema.org/Product JSON-LD in the page body; these OG/product meta tags
  // reinforce it for scrapers that read Open Graph. Price is stored in minor units (cents).
  const priceAmount = (product.price / 100).toFixed(2)
  const totalStock = (product.variants ?? []).reduce(
    (sum, v) => sum + (typeof v.stock === 'number' ? v.stock : 0),
    0,
  )
  const inStock = (product.variants ?? []).length === 0 || totalStock > 0
  const availability = inStock ? 'in stock' : 'out of stock'

  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      title: brandedTitle,
      description,
      url,
      type: 'website',
    },
    twitter: {
      card: 'summary_large_image',
      title: brandedTitle,
      description,
    },
    // No price or availability claims while sales are paused (lib/sales.ts).
    other: SALES_PAUSED
      ? {}
      : {
          'product:price:amount': priceAmount,
          'product:price:currency': 'EUR',
          'product:availability': availability,
          // Legacy aliases some scrapers (incl. Pinterest) still read.
          'og:price:amount': priceAmount,
          'og:price:currency': 'EUR',
          'og:availability': inStock ? 'instock' : 'oos',
        },
  }
}

export default async function ProductPage({ params }: { params: Promise<Params> }) {
  const { slug } = await params
  const product = await fetchProduct(slug)
  if (!product) {
    await applyRedirect(`/products/${slug}`)
    notFound()
  }

  const images: Media[] = (product.images ?? [])
    .map((row) => row.image)
    .filter((m): m is Media => typeof m === 'object' && m !== null)

  const videoFile =
    product.video && typeof product.video.file === 'object' ? product.video.file : null
  const videoPoster =
    product.video && typeof product.video.poster === 'object' ? product.video.poster : null
  const video: GalleryVideo | null = videoFile?.url
    ? {
        id: videoFile.id,
        url: videoFile.url,
        poster: videoPoster?.url ?? images[0]?.url ?? '',
        alt: videoFile.alt ?? `${product.title} video`,
      }
    : null

  const onSale =
    typeof product.compareAtPrice === 'number' && product.compareAtPrice > product.price

  const productUrl = `${SITE_URL}/products/${product.slug}`
  const totalStock = (product.variants ?? []).reduce(
    (sum, v) => sum + (typeof v.stock === 'number' ? v.stock : 0),
    0,
  )
  const inStock = (product.variants ?? []).length === 0 || totalStock > 0

  const category =
    product.category && typeof product.category === 'object' ? product.category : null

  const related = await fetchRelated(product.id, category?.id ?? null)

  // Cheapest configured shipping rate for the "shipping from €X" hint (full cost at checkout).
  const settings = await (await getPayloadClient()).findGlobal({ slug: 'settings' })
  const shippingRates = (
    (settings as { shippingZones?: Array<{ flatRate?: number | null }> }).shippingZones ?? []
  )
    .map((z) => z.flatRate)
    .filter((r): r is number => typeof r === 'number' && r >= 0)
  const shippingFrom = shippingRates.length ? Math.min(...shippingRates) : null

  const breadcrumbItems: Array<{ name: string; url: string }> = [
    { name: 'Shop', url: `${SITE_URL}/products` },
  ]
  if (category?.slug && category?.title) {
    breadcrumbItems.push({ name: category.title, url: `${SITE_URL}/categories/${category.slug}` })
  }
  breadcrumbItems.push({ name: product.title, url: productUrl })

  const jsonLd = [
    {
      '@context': 'https://schema.org/',
      '@type': 'Product',
      name: product.title,
      description:
        product.seoDescription ??
        `${product.title} by Suavius Atelier - hand-designed ${product.material === 'pcb' ? 'PCB' : product.material === 'wood' ? 'wood' : ''} accessory.`,
      image: images.map((img) => img.url).filter(Boolean),
      url: productUrl,
      brand: { '@type': 'Brand', name: 'Suavius Atelier' },
      // No Offer (price) in structured data while sales are paused (lib/sales.ts).
      ...(SALES_PAUSED
        ? {}
        : {
            offers: {
              '@type': 'Offer',
              url: productUrl,
              priceCurrency: 'EUR',
              price: (product.price / 100).toFixed(2),
              availability: inStock
                ? 'https://schema.org/InStock'
                : 'https://schema.org/OutOfStock',
              itemCondition: 'https://schema.org/NewCondition',
            },
          }),
    },
    ...(video
      ? [
          {
            '@context': 'https://schema.org/',
            '@type': 'VideoObject',
            name: `${product.title} - product video`,
            description:
              product.seoDescription ??
              `A close-up look at the ${product.title} by Suavius Atelier, front and back.`,
            thumbnailUrl: [video.poster].filter(Boolean),
            contentUrl: video.url,
            uploadDate: product.createdAt,
          },
        ]
      : []),
    {
      '@context': 'https://schema.org/',
      '@type': 'BreadcrumbList',
      itemListElement: breadcrumbItems.map((b, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: b.name,
        item: b.url,
      })),
    },
  ]

  const visibleBreadcrumbs: Crumb[] = [
    { label: 'Shop', href: '/products' },
    ...(category?.slug && category?.title
      ? [{ label: category.title, href: `/categories/${category.slug}` }]
      : []),
    { label: product.title },
  ]

  return (
    <article className="max-w-7xl mx-auto px-6 pt-10 pb-16 md:pt-12">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <ViewItemTracker
        productId={product.id}
        slug={product.slug ?? ''}
        title={product.title}
        price={product.price}
        currency="EUR"
        category={category?.title ?? null}
      />
      <Breadcrumbs items={visibleBreadcrumbs} className="mb-4 md:mb-8" />
      {/* Phones: title and price, then the gallery, then the purchase panel (the
          info column dissolves into the flex flow). Desktop: gallery beside a sticky column. */}
      <div className="flex flex-col gap-6 md:grid md:gap-14 md:grid-cols-12 md:items-start">
        <div className="order-2 md:order-none md:col-span-7">
          <ProductGallery
            images={images
              .filter((img): img is Media & { url: string } => Boolean(img.url))
              .map<GalleryImage>((img) => ({
                id: img.id,
                url: img.url,
                alt: img.alt ?? product.title,
              }))}
            video={video}
            productTitle={product.title}
          />
        </div>

        <div className="contents md:block md:col-span-5 md:sticky md:top-8">
          <div className="order-1 md:order-none">
            <h1 className="text-[2rem] md:text-5xl text-dark leading-[1.04]">{product.title}</h1>
            {!SALES_PAUSED && (
              <p className="mt-2 md:mt-4 text-xl md:text-2xl text-dark">
                {onSale && (
                  <span className="line-through text-ink-muted mr-3">
                    {formatPrice(product.compareAtPrice!)}
                  </span>
                )}
                <span>{formatPrice(product.price)}</span>
              </p>
            )}
          </div>
          <div className="order-3 md:order-none -mt-6 md:mt-0">
            {SALES_PAUSED ? (
              <p
                role="status"
                className="mt-8 border border-dark/15 bg-warm-mid/40 px-5 py-4 text-sm text-ink leading-relaxed"
              >
                {SALES_PAUSED_NOTICE}
              </p>
            ) : (
              <ProductPurchasePanel
                productId={product.id}
                title={product.title}
                slug={product.slug ?? ''}
                price={product.price}
                imageUrl={images[0]?.url ?? null}
                currency="EUR"
                variants={(product.variants ?? []).map((v) => ({
                  name: v.name,
                  sku: v.sku,
                  stock: typeof v.stock === 'number' ? v.stock : 0,
                }))}
                personalizations={resolvePersonalizations(product)}
              />
            )}

            {!SALES_PAUSED && <TrustShippingNote shippingFrom={shippingFrom} currency="EUR" />}

            {product.description && (
              <div className="prose prose-neutral mt-10 max-w-none text-ink border-t border-dark/15 pt-8">
                <RichText data={product.description} />
              </div>
            )}

            {!SALES_PAUSED && product.material === 'wood' && (
              <RegisterInterestDialog
                productId={product.id}
                topic="gold-foil-personalization"
                title="Gold-foil personalisation"
                blurb="Hand-pressed gold-foil monogramming for our wood pieces is on its way. Tell us you would like it and we will email you the moment it is ready. Your coaster ships plain in the meantime."
              />
            )}

            <ProductSpecs product={product} />

            <ShareButtons
              url={productUrl}
              title={product.title}
              imageUrl={images[0]?.url ? `${SITE_URL}${images[0].url}` : null}
            />
          </div>
        </div>
      </div>

      <RelatedProducts products={related} />
    </article>
  )
}
