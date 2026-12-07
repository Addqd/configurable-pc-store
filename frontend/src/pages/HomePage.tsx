import { useTranslation } from 'react-i18next'
import { StorefrontLayout } from '../components/layout/StorefrontLayout'
import { PromotionalBanner } from '../components/PromotionalBanner'
import { ProductSection } from '../components/ProductSection'
import { WhyChooseUs } from '../components/WhyChooseUs'
import { useListProductsApiV1ProductsGet } from '../api/generated/client'
import { productFromSummary } from '../api/catalogAdapter'
import catalogArtwork from '../assets/home/catalog.png'
import catalogCenterArtwork from '../assets/home/catalog closet.png'
import constructorArtwork from '../assets/home/constructor.png'
import constructorCenterArtwork from '../assets/home/configurator display.png'
import { HiMiniCube, HiMiniCpuChip, HiMiniCubeTransparent } from 'react-icons/hi2'

export function HomePage() {
  const { t } = useTranslation()
  const prebuilts = useListProductsApiV1ProductsGet({ category: 'prebuilt', page_size: 6 })
  const gpus = useListProductsApiV1ProductsGet({ category: 'gpu', page_size: 6 })
  const cpus = useListProductsApiV1ProductsGet({ category: 'cpu', page_size: 6 })
  const mobos = useListProductsApiV1ProductsGet({ category: 'mobo', page_size: 6 })

  return (
    <StorefrontLayout mainClassName="pt-20 px-4">
      <div className="max-w-[1320px] mx-auto">
          {/* Promo card 1 - Catalog */}
          <div className="mt-4 mb-[17px] [container-type:inline-size]">
            <PromotionalBanner
              image={catalogArtwork}
              centerImage={catalogCenterArtwork}
              title={t('home.catalog_title')}
              description={t('home.catalog_description')}
              ctaText={t('home.catalog_button')}
              ctaHref="/catalog"
              artworkVariant="catalog"
            />
          </div>

          {/* Promo card 2 - Configurator */}
          <div className="mb-2 [container-type:inline-size]">
            <PromotionalBanner
              image={constructorArtwork}
              centerImage={constructorCenterArtwork}
              title={t('home.builder_title')}
              description={t('home.builder_description')}
              ctaText={t('home.builder_button')}
              ctaHref="/builder"
              artworkVariant="constructor"
            />
          </div>

          {/* Product Sections: each section owns its request and its own state, and
              every card shares the same storefront thumbnail geometry. */}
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
    </StorefrontLayout>
  )
}
