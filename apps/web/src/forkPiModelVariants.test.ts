import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  buildPiVariantCatalog,
  canonicalPiFavorites,
  piFavoriteToggles,
  piVariantDescriptors,
  piVariantSearchTerms,
  recallPiVariant,
  rememberPiVariant,
  resolvePiVariantChange,
} from "./forkPiModelVariants";
import { removeLocalStorageItem } from "./hooks/useLocalStorage";

const model = (id: string) => `fireworks/accounts/fireworks/models/${id}`;
const router = (id: string) => `fireworks/accounts/fireworks/routers/${id}`;
const options = (...slugs: ReadonlyArray<string>) => slugs.map((slug) => ({ slug, name: slug }));

const GLM = model("glm-5p3");
const glmCatalog = buildPiVariantCatalog([
  { slug: GLM, name: "GLM 5.3" },
  { slug: router("glm-5p3-fast"), name: "GLM 5.3 Fast" },
  { slug: router("glm-5p3-flex-spot"), name: "GLM 5.3 Flex Spot" },
  { slug: router("glm-5p3-us"), name: "GLM 5.3 (US)" },
]);

describe("buildPiVariantCatalog", () => {
  it("folds siblings only under a base the catalog lists", () => {
    const { baseByVariant } = buildPiVariantCatalog(
      options(
        "explabs/claude-opus-5",
        "explabs/claude-opus-5-fast",
        "explabs/orphan-fast",
        "openai/gpt-6",
        "openai/gpt-6-fast",
        model("glm-5p3-flash"),
        router("glm-5p3-flash-ultrafast"),
        router("glm-5p3-flash-us-spot"),
        router("ember-1-spot"),
        router("glm-latest"),
        router("glm-fast-latest"),
        router("glm-flash-latest"),
      ),
    );
    expect(Object.fromEntries(baseByVariant)).toEqual({
      "explabs/claude-opus-5-fast": "explabs/claude-opus-5",
      [router("glm-5p3-flash-ultrafast")]: model("glm-5p3-flash"),
      [router("glm-5p3-flash-us-spot")]: model("glm-5p3-flash"),
      [router("glm-fast-latest")]: router("glm-latest"),
    });
  });

  it("uses a legacy US model only while no US router exists", () => {
    const legacy = model("ultramarine-1-flash-us");
    const listed = [model("ultramarine-1-flash"), legacy];
    expect([...buildPiVariantCatalog(options(...listed)).baseByVariant.keys()]).toEqual([legacy]);
    const us = router("ultramarine-1-flash-us");
    expect([...buildPiVariantCatalog(options(...listed, us)).baseByVariant.keys()]).toEqual([us]);
  });

  it("leaves speed siblings alone when the base has its own service tier", () => {
    const listed = options("explabs/a", "explabs/a-fast");
    expect(buildPiVariantCatalog(listed, () => true).baseByVariant.size).toBe(0);
  });

  it("pairs explabs (Fast) display names even when the fast slug omits a qualifier", () => {
    const catalog = buildPiVariantCatalog([
      { slug: "explabs/deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214" },
      {
        slug: "explabs/deepseek-v4.1-flash-1214-uncensored",
        name: "DeepSeek V4.1 Flash 1214 Uncensored",
      },
      {
        slug: "explabs/deepseek-v4.1-flash-1214-fast",
        name: "DeepSeek V4.1 Flash 1214 Uncensored (Fast)",
      },
    ]);
    expect(Object.fromEntries(catalog.baseByVariant)).toEqual({
      "explabs/deepseek-v4.1-flash-1214-fast": "explabs/deepseek-v4.1-flash-1214-uncensored",
    });
  });
});

describe("Speed and Routing", () => {
  const values = (slug: string) => {
    const { speed, route } = piVariantDescriptors(glmCatalog, slug);
    return [speed?.currentValue, route?.currentValue];
  };

  it("shows one control as Standard while the other names the variant", () => {
    expect(values(GLM)).toEqual(["default", "standard"]);
    expect(values(router("glm-5p3-fast"))).toEqual(["fast", "standard"]);
    expect(values(router("glm-5p3-flex-spot"))).toEqual(["default", "flex-spot"]);
  });

  it.each([
    [GLM, "fast", "standard", router("glm-5p3-fast")],
    [router("glm-5p3-us"), "fast", "us", router("glm-5p3-fast")],
    [router("glm-5p3-fast"), "fast", "flex-spot", router("glm-5p3-flex-spot")],
    [router("glm-5p3-fast"), "default", "standard", GLM],
    [router("glm-5p3-us"), "default", "standard", GLM],
    [router("glm-5p3-us"), "default", "us", router("glm-5p3-us")],
  ])("turns a pick on %s into the real slug", (slug, serviceTier, contextWindow, expected) => {
    expect(
      resolvePiVariantChange(glmCatalog, slug, [
        { id: "thinking", value: "high" },
        { id: "serviceTier", value: serviceTier },
        { id: "contextWindow", value: contextWindow },
      ]),
    ).toEqual({ slug: expected, options: [{ id: "thinking", value: "high" }] });
  });
});

describe("remembered variants", () => {
  afterEach(() => removeLocalStorageItem("t3code:fork-pi-variant-prefs:v1"));

  it("returns to the base once Standard is picked or the variant leaves the catalog", () => {
    rememberPiVariant(glmCatalog, router("glm-5p3-us"));
    expect(recallPiVariant(glmCatalog, GLM)).toBe(router("glm-5p3-us"));
    expect(recallPiVariant(buildPiVariantCatalog(options(GLM)), GLM)).toBe(GLM);
    rememberPiVariant(glmCatalog, GLM);
    expect(recallPiVariant(glmCatalog, GLM)).toBe(GLM);
  });
});

describe("favorites and search", () => {
  const fast = { provider: "pi", model: router("glm-5p3-fast") };
  const base = { provider: "pi", model: GLM };

  it("treats a starred variant as its group and unstars every saved slug", () => {
    expect(canonicalPiFavorites([fast, base], new Map([["pi", glmCatalog]]))).toEqual([base]);
    expect(piFavoriteToggles([fast, base], glmCatalog, base)).toEqual([fast.model, base.model]);
    expect(piFavoriteToggles([], glmCatalog, base)).toEqual([GLM]);
  });

  it("matches only the variant words a query names", () => {
    expect(piVariantSearchTerms(glmCatalog, GLM, "glm ultrafast")).not.toContain("ultrafast");
    expect(piVariantSearchTerms(glmCatalog, GLM, "spot").split(" ")).toContain("spot");
    expect(piVariantSearchTerms(glmCatalog, GLM, router("glm-5p3-us"))).toBe(router("glm-5p3-us"));
  });
});
