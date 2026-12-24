/** Slugs treated as Amazon-style hero / main product shots (gallery + A+). */
export const HERO_SHOT_SLUGS = new Set(["hero", "main"]);

export const HERO_SHOT_WHITE_BACKGROUND_SUFFIX =
  " Mandatory: pure seamless white background (#FFFFFF) across the entire image. Amazon main-image style studio photography on white only. No colored, gradient, lifestyle, textured, or scenic backgrounds behind the product.";

export function isHeroShotSlug(slug: string | undefined): boolean {
  return HERO_SHOT_SLUGS.has((slug ?? "").trim().toLowerCase());
}