import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useMessages } from "gt-react";
import { createContext, use } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import {
  buildPiVariantCatalog,
  canonicalPiFavorites,
  canonicalPiModel,
  piFavoriteToggles,
  type PiVariantCatalog,
  piVariantDescriptors,
  piVariantSearchTerms,
  recallPiVariant,
  rememberPiVariant,
  resolvePiVariantChange,
} from "../../forkPiModelVariants";
import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { TraitsSelectionInput } from "./TraitsPicker";

type PiVariantCatalogs = ReadonlyMap<ProviderInstanceId, PiVariantCatalog>;

const NO_CATALOGS: PiVariantCatalogs = new Map();

/** Set only by the composer's picker, so Settings pickers keep listing Pi's own slugs. */
export const ForkPiVariantsContext = createContext(NO_CATALOGS);

function buildCatalogs(
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>,
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>,
): PiVariantCatalogs {
  const catalogs = new Map<ProviderInstanceId, PiVariantCatalog>();
  for (const { instanceId, driverKind, models } of instanceEntries) {
    if (driverKind !== "pi") continue;
    const catalog = buildPiVariantCatalog(modelOptionsByInstance.get(instanceId) ?? [], (slug) =>
      Boolean(
        models
          .find((model) => model.slug === slug)
          ?.capabilities?.optionDescriptors?.some(({ id }) => id === "serviceTier"),
      ),
    );
    if (catalog.baseByVariant.size > 0) catalogs.set(instanceId, catalog);
  }
  return catalogs.size > 0 ? catalogs : NO_CATALOGS;
}

/** A switch between variants of one model keeps its Thinking level and other options. */
function carryOptions(
  instanceId: ProviderInstanceId,
  slug: string,
  options: TraitsSelectionInput["modelOptions"],
) {
  useComposerDraftStore.setState((state) => {
    const { [slug]: _previous, ...others } = state.stickyOptionsByModelByProvider[instanceId] ?? {};
    return {
      stickyOptionsByModelByProvider: {
        ...state.stickyOptionsByModelByProvider,
        [instanceId]: options && options.length > 0 ? { ...others, [slug]: options } : others,
      },
    };
  });
}

interface ComposerPickerInput {
  readonly traits: TraitsSelectionInput | null;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly selectedModel: string;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly picker: {
    readonly activeInstanceId: ProviderInstanceId;
    readonly model: string;
    readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
    readonly selectedModelSelection: ModelSelection;
    readonly multipleModelSelections: ReadonlyArray<ModelSelection> | null;
    readonly onMultipleModelSelectionsChange: (
      selections: ReadonlyArray<ModelSelection> | null,
    ) => void;
    readonly onProviderModelSelect: (
      instanceId: ProviderInstanceId,
      model: string,
      options?: { focusComposer?: boolean },
    ) => void;
  };
}

/**
 * Shows Pi's speed and routing siblings as one picker row with Speed and Routing controls. The
 * picker sees base slugs; every write that leaves it names the real Pi slug.
 */
export function useForkPiModelVariants(input: ComposerPickerInput) {
  const { traits, selectedInstanceId, selectedModel, picker } = input;
  const setProviderModelOptions = useComposerDraftStore((store) => store.setProviderModelOptions);
  const resolve = useMessages();
  const catalogs = buildCatalogs(input.instanceEntries, picker.modelOptionsByInstance);
  if (catalogs === NO_CATALOGS) return { catalogs, picker, traits, triggerTraits: traits };

  const canonical = <Selection extends ModelSelection>(selection: Selection) => ({
    ...selection,
    model: canonicalPiModel(catalogs.get(selection.instanceId), selection.model),
  });
  const current = picker.multipleModelSelections ?? [picker.selectedModelSelection];
  const currentFor = (instanceId: ProviderInstanceId, row: string) =>
    [...current, picker.selectedModelSelection].find(
      (selection) => selection.instanceId === instanceId && canonical(selection).model === row,
    );
  const realSlug = (instanceId: ProviderInstanceId, row: string) =>
    currentFor(instanceId, row)?.model ?? recallPiVariant(catalogs.get(instanceId), row);

  const modelOptionsByInstance = new Map(
    [...picker.modelOptionsByInstance].map(([instanceId, options]) => {
      const catalog = catalogs.get(instanceId);
      return [
        instanceId,
        catalog ? options.filter(({ slug }) => !catalog.baseByVariant.has(slug)) : options,
      ] as const;
    }),
  );
  const variantPicker: ComposerPickerInput["picker"] = {
    activeInstanceId: picker.activeInstanceId,
    model: canonicalPiModel(catalogs.get(picker.activeInstanceId), picker.model),
    modelOptionsByInstance,
    selectedModelSelection: canonical(picker.selectedModelSelection),
    multipleModelSelections: picker.multipleModelSelections?.map(canonical) ?? null,
    onMultipleModelSelectionsChange: (selections) =>
      picker.onMultipleModelSelectionsChange(
        selections?.map(
          (selection) =>
            currentFor(selection.instanceId, selection.model) ?? {
              ...selection,
              model: realSlug(selection.instanceId, selection.model),
            },
        ) ?? null,
      ),
    onProviderModelSelect: (instanceId, model, options) =>
      picker.onProviderModelSelect(instanceId, realSlug(instanceId, model), options),
  };

  const catalog = catalogs.get(selectedInstanceId);
  const { speed, route } = catalog
    ? piVariantDescriptors(catalog, selectedModel, resolve)
    : { speed: null, route: null };
  if (!traits || !catalog || (!speed && !route)) {
    return { catalogs, picker: variantPicker, traits, triggerTraits: traits };
  }

  const withDescriptors = (descriptors: ReadonlyArray<typeof speed>) =>
    traits.models.map((model) =>
      model.slug === selectedModel
        ? {
            ...model,
            capabilities: {
              ...model.capabilities,
              optionDescriptors: [
                ...(model.capabilities?.optionDescriptors ?? []),
                ...descriptors.filter((descriptor) => descriptor !== null),
              ],
            },
          }
        : model,
    );
  const { threadRef, onDraftModelOptionsChange, ...shared } = traits;
  const target = threadRef ?? ("draftId" in traits ? traits.draftId : undefined);
  const variantTraits = {
    ...shared,
    models: withDescriptors([speed, route]),
    modelOptions: resolvePiVariantChange(catalog, selectedModel, traits.modelOptions ?? undefined)
      .options,
    onModelOptionsChange: (nextOptions) => {
      const change = resolvePiVariantChange(catalog, selectedModel, nextOptions);
      if (change.slug === selectedModel) {
        if (!target) return;
        setProviderModelOptions(target, traits.provider, change.options, {
          instanceId: selectedInstanceId,
          model: selectedModel,
          persistSticky: true,
        });
        onDraftModelOptionsChange?.();
        return;
      }
      rememberPiVariant(catalog, change.slug);
      carryOptions(selectedInstanceId, change.slug, change.options);
      if (picker.multipleModelSelections) {
        picker.onMultipleModelSelectionsChange(
          picker.multipleModelSelections.map((selection) =>
            selection.instanceId === selectedInstanceId && selection.model === selectedModel
              ? { ...selection, model: change.slug }
              : selection,
          ),
        );
      }
      // Also needed with several models picked: the draft's own selection drives these controls
      // and supplies this model's options when the message is sent.
      picker.onProviderModelSelect(selectedInstanceId, change.slug, { focusComposer: false });
    },
  } satisfies TraitsSelectionInput;
  return {
    catalogs,
    picker: variantPicker,
    traits: variantTraits,
    // The trigger names a route only when one is in use.
    triggerTraits:
      route?.type === "select" && route.currentValue === "standard"
        ? { ...variantTraits, models: withDescriptors([speed]) }
        : variantTraits,
  };
}

interface ModelFavorite {
  readonly provider: ProviderInstanceId;
  readonly model: string;
}

/** Favorites and search for the picker's folded Pi rows; both pass through outside the composer. */
export function useForkPiPickerRows(
  favorites: ReadonlyArray<ModelFavorite>,
  toggleModelFavorite: (provider: ProviderInstanceId, model: string) => Promise<void>,
) {
  const catalogs = use(ForkPiVariantsContext);
  return {
    favorites: canonicalPiFavorites(favorites, catalogs),
    toggleFavorite: (provider: ProviderInstanceId, model: string) => {
      const row = { provider, model };
      const slugs = piFavoriteToggles(favorites, catalogs.get(provider), row);
      void (async () => {
        for (const slug of slugs) await toggleModelFavorite(provider, slug);
      })();
    },
    searchTerms: (instanceId: ProviderInstanceId, slug: string, query: string) =>
      piVariantSearchTerms(catalogs.get(instanceId), slug, query),
  };
}
