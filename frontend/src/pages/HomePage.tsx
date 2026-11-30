import { useTranslation } from 'react-i18next'
import { Header } from '../components/Header'
import { PromotionalBanner } from '../components/PromotionalBanner'
import { ProductSection } from '../components/ProductSection'
import { WhyChooseUs } from '../components/WhyChooseUs'
import { Footer } from '../components/Footer'
import { STOREFRONT_MAIN, STOREFRONT_SHELL } from '../components/layout/storefrontLayout'
import { useListProductsApiV1ProductsGet } from '../api/generated/client'
import { productFromSummary } from '../api/catalogAdapter'
import catalogBg from '../assets/home/home-hero-catalog-bg.png'
import configuratorBg from '../assets/home/home-hero-configurator-bg.png'
import { HiMiniCube, HiMiniCpuChip, HiMiniCubeTransparent } from 'react-icons/hi2'

export function HomePage() {
  const { t } = useTranslation()
  const prebuilts = useListProductsApiV1ProductsGet({ category: 'prebuilt', page_size: 6 })
  const gpus = useListProductsApiV1ProductsGet({ category: 'gpu', page_size: 6 })
  const cpus = useListProductsApiV1ProductsGet({ category: 'cpu', page_size: 6 })
  const mobos = useListProductsApiV1ProductsGet({ category: 'mobo', page_size: 6 })

  return (
    <div className={STOREFRONT_SHELL}>
      <Header />

      <main className={`${STOREFRONT_MAIN} pt-20 px-4`}>
        <div className="max-w-[1320px] mx-auto">
          {/* Banner 1 - Catalog */}
          <div className="mt-4 mb-6">
            <PromotionalBanner
              backgroundImage={catalogBg}
              title={
                <>
                  {t('home.catalog_cta').split(' ').slice(0, -1).join(' ')}{' '}
                  <span className="text-primary">{t('home.catalog_cta').split(' ').slice(-1)[0]}</span>
                </>
              }
              description={t('home.catalog_description')}
              ctaText={t('home.catalog_button')}
              ctaHref="/catalog"
            />
          </div>

          {/* Banner 2 - Configurator */}
          <div className="mb-8">
            <PromotionalBanner
              backgroundImage={configuratorBg}
              title={
                <>
                  {t('home.builder_cta').split(' ').slice(0, -1).join(' ')}{' '}
                  <span className="text-primary">{t('home.builder_cta').split(' ').slice(-1)[0]}</span>
                </>
              }
              description={t('home.builder_description')}
              ctaText={t('home.builder_button')}
              ctaHref="/builder"
              paddingY="min-[1100px]:py-4"
            />
          </div>

          {/* Product Sections: each section owns its request and its own state. */}
          <ProductSection
            titleKey="home.categories.prebuilt"
            icon={HiMiniCube}
            products={(prebuilts.data?.items ?? []).map(productFromSummary)}
            catalogUrl="/catalog?category=prebuilt"
            isLoading={prebuilts.isLoading}
            isError={prebuilts.isError}
            onRetry={() => void prebuilts.refetch()}
          />

          <ProductSection
            titleKey="home.categories.gpu"
            icon={HiMiniCpuChip}
            products={(gpus.data?.items ?? []).map(productFromSummary)}
            catalogUrl="/catalog?category=gpu"
            isLoading={gpus.isLoading}
            isError={gpus.isError}
            onRetry={() => void gpus.refetch()}
          />

          <ProductSection
            titleKey="home.categories.cpu"
            icon={HiMiniCpuChip}
            products={(cpus.data?.items ?? []).map(productFromSummary)}
            catalogUrl="/catalog?category=cpu"
            isLoading={cpus.isLoading}
            isError={cpus.isError}
            onRetry={() => void cpus.refetch()}
          />

          <ProductSection
            titleKey="home.categories.mobo"
            icon={HiMiniCubeTransparent}
            products={(mobos.data?.items ?? []).map(productFromSummary)}
            catalogUrl="/catalog?category=mobo"
            isLoading={mobos.isLoading}
            isError={mobos.isError}
            onRetry={() => void mobos.refetch()}
          />

          {/* Why Choose Us */}
          <div className="mt-8">
            <WhyChooseUs />
          </div>
        </div>
      </main>

      {/* The Footer belongs to the page shell, not to the main region: it follows the
          content in normal flow. Its own `mt-12` is the 48px gap the collapsed
          `mt-8` wrapper used to produce, and the shared Footer already centres its
          card in the same 1320px column as the content above. */}
      <Footer />
    </div>
  )
}
