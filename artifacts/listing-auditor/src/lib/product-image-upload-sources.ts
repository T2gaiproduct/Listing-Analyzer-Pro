/**
 * Product image intake uses two different browser flows — do not wire both buttons to the same `<input>`.
 *
 * | UI label              | Role    | HTML contract                                      |
 * |-----------------------|---------|----------------------------------------------------|
 * | Upload from device    | Gallery | `type="file"`, `accept="image/*"`, `multiple`      |
 * | Use camera            | Camera  | `type="file"`, `accept="image/*"`, `capture`       |
 *
 * Gallery opens the filesystem / photo library. Camera requests a live capture (`capture="environment"` on mobile).
 * UI: "Use camera" is shown below md (768px) only; desktop upload uses gallery/files.
 * Processing (resize, data URLs) may share one handler; the triggers must remain separate inputs.
 *
 * Use `ProductImageFileInputs` so this stays consistent across Build Your Brand and Create Graphics.
 */
export const PRODUCT_IMAGE_GALLERY_ACCEPT = "image/*";

/** Rear-facing camera on phones; still a file picker on desktop without a camera. */
export const PRODUCT_IMAGE_CAMERA_CAPTURE = "environment" as const;