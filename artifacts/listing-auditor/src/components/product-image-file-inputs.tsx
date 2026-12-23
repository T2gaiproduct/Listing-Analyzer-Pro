import { forwardRef, useImperativeHandle, useRef } from "react";
import {
  PRODUCT_IMAGE_CAMERA_CAPTURE,
  PRODUCT_IMAGE_GALLERY_ACCEPT,
} from "@/lib/product-image-upload-sources";

export type ProductImageFileInputsHandle = {
  /** Opens gallery / filesystem picker (Upload from device). */
  openGalleryPicker: () => void;
  /** Opens camera capture flow (Use camera) — not the same as gallery. */
  openCameraCapture: () => void;
};

type ProductImageFileInputsProps = {
  onFiles: (files: FileList | null) => void;
  galleryMultiple?: boolean;
};

export const ProductImageFileInputs = forwardRef<
  ProductImageFileInputsHandle,
  ProductImageFileInputsProps
>(function ProductImageFileInputs({ onFiles, galleryMultiple = true }, ref) {
  const galleryRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    openGalleryPicker: () => galleryRef.current?.click(),
    openCameraCapture: () => cameraRef.current?.click(),
  }));

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onFiles(e.target.files);
    e.target.value = "";
  };

  return (
    <>
      <input
        ref={galleryRef}
        type="file"
        accept={PRODUCT_IMAGE_GALLERY_ACCEPT}
        multiple={galleryMultiple}
        className="hidden"
        onChange={handleChange}
        aria-hidden
        tabIndex={-1}
      />
      <input
        ref={cameraRef}
        type="file"
        accept={PRODUCT_IMAGE_GALLERY_ACCEPT}
        capture={PRODUCT_IMAGE_CAMERA_CAPTURE}
        className="hidden"
        onChange={handleChange}
        aria-hidden
        tabIndex={-1}
      />
    </>
  );
});