import type { ProviderOptionDescriptor, ProviderOptionSelection } from "@t3tools/contracts/model";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-react";

import { readLocalStorageValue, writeLocalStorageValue } from "./hooks/useLocalStorage";
import type { MessageResolver } from "./i18n/messages";

const SPEEDS = [
  { id: "fast", label: msg("Fast") },
  { id: "ultrafast", label: msg("Ultrafast") },
] as const;
const ROUTES = [
  { id: "flex", label: msg("Flex") },
  { id: "spot", label: msg("Spot") },
  { id: "flex-spot", label: msg("Flex Spot") },
  { id: "us", label: msg("US") },
  { id: "us-spot", label: msg("US Spot") },
] as const;

type PiSpeed = (typeof SPEEDS)[number]["id"];
type PiRoute = (typeof ROUTES)[number]["id"];
type PiVariantKind = PiSpeed | PiRoute;

// Longest first, so `-flex-spot` is not read as the Spot route of a `-flex` model.
const ROUTER_SUFFIXES = [
  "flex-spot",
  "us-spot",
  "ultrafast",
  "fast",
  "flex",
  "spot",
  "us",
] as const satisfies ReadonlyArray<PiVariantKind>;

const EXPLABS_PREFIX = "explabs/";
const FIREWORKS_MODELS = "fireworks/accounts/fireworks/models/";
const FIREWORKS_ROUTERS = "fireworks/accounts/fireworks/routers/";

interface PiCatalogOption {
  readonly slug: string;
  readonly name: string;
  readonly isUnavailable?: boolean;
}

interface PiVariant {
  readonly kind: PiVariantKind;
  readonly slug: string;
  readonly name: string;
}

export interface PiVariantCatalog {
  /** The variants folded under each base slug. */
  readonly variantsByBase: ReadonlyMap<string, ReadonlyArray<PiVariant>>;
  readonly baseByVariant: ReadonlyMap<string, string>;
}

const EMPTY_CATALOG: PiVariantCatalog = { variantsByBase: new Map(), baseByVariant: new Map() };

const EXPLABS_FAST_NAME = /\s+\(fast\)$/iu;

/** The base and variant a slug could name, most specific reading first. */
function variantReadings(
  slug: string,
  name: string,
  explabsSlugByName: ReadonlyMap<string, string>,
): ReadonlyArray<{ base: string; kind: PiVariantKind }> {
  if (slug.startsWith(EXPLABS_PREFIX)) {
    const candidates: Array<{ base: string; kind: PiVariantKind }> = [];
    if (EXPLABS_FAST_NAME.test(name)) {
      const baseSlug = explabsSlugByName.get(
        name.replace(EXPLABS_FAST_NAME, "").trim().toLowerCase(),
      );
      if (baseSlug && baseSlug !== slug) candidates.push({ base: baseSlug, kind: "fast" });
    }
    if (slug.endsWith("-fast")) {
      candidates.push({ base: slug.slice(0, -"-fast".length), kind: "fast" });
    }
    return candidates;
  }
  if (slug.startsWith(FIREWORKS_MODELS)) {
    return slug.endsWith("-us") ? [{ base: slug.slice(0, -"-us".length), kind: "us" }] : [];
  }
  if (!slug.startsWith(FIREWORKS_ROUTERS)) return [];
  if (slug.endsWith("-fast-latest")) {
    return [{ base: `${slug.slice(0, -"-fast-latest".length)}-latest`, kind: "fast" }];
  }
  const router = slug.slice(FIREWORKS_ROUTERS.length);
  return ROUTER_SUFFIXES.filter((kind) => router.endsWith(`-${kind}`)).map((kind) => ({
    base: `${FIREWORKS_MODELS}${router.slice(0, -(kind.length + 1))}`,
    kind,
  }));
}

/**
 * Folds the speed and routing siblings that Pi lists as separate models. A sibling keeps its own
 * row when its base is missing, or when the base already has a service tier of its own.
 */
export function buildPiVariantCatalog(
  options: ReadonlyArray<PiCatalogOption>,
  hasNativeServiceTier: (slug: string) => boolean = () => false,
): PiVariantCatalog {
  const available = options.filter((option) => !option.isUnavailable);
  const slugs = new Set(available.map((option) => option.slug));
  // Explabs occasionally omits qualifiers like `-uncensored` from a `-fast` slug while keeping
  // them in the display name, so match `(Fast)` names to their exact base display name first.
  const explabsSlugByName = new Map<string, string>();
  for (const { slug, name } of available) {
    if (!slug.startsWith(EXPLABS_PREFIX)) continue;
    const key = name.trim().toLowerCase();
    if (!explabsSlugByName.has(key)) explabsSlugByName.set(key, slug);
  }
  const folds = new Map<string, { base: string; kind: PiVariantKind; name: string }>();
  for (const { slug, name } of available) {
    const reading = variantReadings(slug, name, explabsSlugByName).find(({ base }) =>
      slugs.has(base),
    );
    if (!reading) continue;
    if (SPEEDS.some(({ id }) => id === reading.kind) && hasNativeServiceTier(reading.base)) {
      continue;
    }
    // Fireworks' older US ids are plain models; the router of the same name replaces them.
    const supersededBy = `${FIREWORKS_ROUTERS}${slug.slice(FIREWORKS_MODELS.length)}`;
    if (slug.startsWith(FIREWORKS_MODELS) && slugs.has(supersededBy)) continue;
    folds.set(slug, { ...reading, name });
  }
  const variantsByBase = new Map<string, Array<PiVariant>>();
  const baseByVariant = new Map<string, string>();
  for (const [slug, { base, kind, name }] of folds) {
    if (folds.has(base)) continue;
    baseByVariant.set(slug, base);
    variantsByBase.set(base, [...(variantsByBase.get(base) ?? []), { kind, slug, name }]);
  }
  return baseByVariant.size === 0 ? EMPTY_CATALOG : { variantsByBase, baseByVariant };
}

export function canonicalPiModel(catalog: PiVariantCatalog | undefined, slug: string): string {
  return catalog?.baseByVariant.get(slug) ?? slug;
}

const SPEED_OPTION_ID = "serviceTier";
// The composer trigger prints this option's value as its muted secondary tag.
const ROUTE_OPTION_ID = "contextWindow";
const STANDARD_SPEED = "default";
const STANDARD_ROUTE = "standard";

/**
 * Speed and Routing as the option descriptors the composer already renders natively. Their values
 * never reach the server: `resolvePiVariantChange` turns a pick into a model slug.
 */
export function piVariantDescriptors(
  catalog: PiVariantCatalog,
  slug: string,
  resolve: MessageResolver = mSource,
): {
  readonly speed: ProviderOptionDescriptor | null;
  readonly route: ProviderOptionDescriptor | null;
} {
  const variants = catalog.variantsByBase.get(canonicalPiModel(catalog, slug)) ?? [];
  const current = variants.find((variant) => variant.slug === slug)?.kind;
  const offered = (kind: PiVariantKind) => variants.some((variant) => variant.kind === kind);
  const choices = <Kind extends PiVariantKind>(
    kinds: ReadonlyArray<{ readonly id: Kind; readonly label: string }>,
  ) =>
    kinds.filter(({ id }) => offered(id)).map(({ id, label }) => ({ id, label: resolve(label) }));
  const speeds = choices(SPEEDS);
  const routes = choices(ROUTES);
  return {
    speed:
      speeds.length === 0
        ? null
        : {
            id: SPEED_OPTION_ID,
            label: resolve(msg("Speed")),
            type: "select",
            options: [
              { id: STANDARD_SPEED, label: resolve(msg("Standard")), isDefault: true },
              ...speeds,
            ],
            currentValue: speeds.find(({ id }) => id === current)?.id ?? STANDARD_SPEED,
          },
    route:
      routes.length === 0
        ? null
        : {
            id: ROUTE_OPTION_ID,
            label: resolve(msg("Routing")),
            type: "select",
            options: [
              { id: STANDARD_ROUTE, label: resolve(msg("Standard")), isDefault: true },
              ...routes,
            ],
            currentValue: routes.find(({ id }) => id === current)?.id ?? STANDARD_ROUTE,
          },
  };
}

/** Splits an options write into the model's own options and the slug a Speed or Routing pick names. */
export function resolvePiVariantChange(
  catalog: PiVariantCatalog,
  slug: string,
  nextOptions: ReadonlyArray<ProviderOptionSelection> | undefined,
): { readonly slug: string; readonly options: ReadonlyArray<ProviderOptionSelection> | undefined } {
  const { speed, route } = piVariantDescriptors(catalog, slug);
  const injected = [speed, route].filter((descriptor) => descriptor !== null);
  const options = nextOptions?.filter(({ id }) => !injected.some((item) => item.id === id));
  const base = canonicalPiModel(catalog, slug);
  const changed = injected
    .map((descriptor) => ({
      from: descriptor.currentValue,
      to: nextOptions?.find(({ id }) => id === descriptor.id)?.value,
    }))
    .find(({ from, to }) => to !== undefined && to !== from);
  return {
    slug: changed
      ? (catalog.variantsByBase.get(base)?.find(({ kind }) => kind === changed.to)?.slug ?? base)
      : slug,
    options: options && options.length > 0 ? options : undefined,
  };
}

interface ModelRef<Instance extends string> {
  readonly provider: Instance;
  readonly model: string;
}

/** Saved favorites as picker rows: a starred variant stars the row it is folded into. */
export function canonicalPiFavorites<Instance extends string>(
  favorites: ReadonlyArray<ModelRef<Instance>>,
  catalogs: ReadonlyMap<Instance, PiVariantCatalog>,
): ReadonlyArray<ModelRef<Instance>> {
  const seen = new Set<string>();
  return favorites.flatMap(({ provider, model }) => {
    const row = canonicalPiModel(catalogs.get(provider), model);
    const key = `${provider}\0${row}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ provider, model: row }];
  });
}

/** The saved slugs a click on a row's star flips: all that are starred, else the base. */
export function piFavoriteToggles<Instance extends string>(
  favorites: ReadonlyArray<ModelRef<Instance>>,
  catalog: PiVariantCatalog | undefined,
  row: ModelRef<Instance>,
): ReadonlyArray<string> {
  const saved = favorites
    .filter(
      ({ provider, model }) =>
        provider === row.provider && canonicalPiModel(catalog, model) === row.model,
    )
    .map(({ model }) => model);
  return saved.length > 0 ? [...new Set(saved)] : [row.model];
}

/**
 * Words from a row's folded variants that the query names. Only matching words are returned, so a
 * row does not surface through a fuzzy match on a variant nobody asked for.
 */
export function piVariantSearchTerms(
  catalog: PiVariantCatalog | undefined,
  slug: string,
  query: string,
): string {
  const variants = catalog?.variantsByBase.get(slug);
  if (!variants) return "";
  const tokens = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const words = variants.flatMap((variant) => [
    ...variant.name.toLowerCase().split(/\s+/u),
    ...variant.kind.split("-"),
    variant.slug.toLowerCase(),
  ]);
  return [...new Set(words)]
    .filter((word) => tokens.some((token) => word.includes(token)))
    .join(" ");
}

const VARIANT_PREFS_KEY = "t3code:fork-pi-variant-prefs:v1";
const VariantPrefs = Schema.Record(Schema.String, Schema.String);

/** Remembers the variant last used for its base; picking Standard forgets it. */
export function rememberPiVariant(catalog: PiVariantCatalog, slug: string) {
  const base = canonicalPiModel(catalog, slug);
  writeLocalStorageValue(
    VARIANT_PREFS_KEY,
    ({ [base]: _previous, ...others }) => (slug === base ? others : { ...others, [base]: slug }),
    {},
    VariantPrefs,
  );
}

export function recallPiVariant(catalog: PiVariantCatalog | undefined, base: string): string {
  const slug = readLocalStorageValue(VARIANT_PREFS_KEY, {}, VariantPrefs)[base];
  return slug !== undefined && catalog?.baseByVariant.get(slug) === base ? slug : base;
}
