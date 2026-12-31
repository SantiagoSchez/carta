import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Address } from "./api";
import { avatarColor, initials } from "./format";
import { askSenderImage, onSenderImage, senderImage } from "./senderImages";

/** Lo que tiene que estar a la vista para pedir su imagen: al pasar deprisa por la lista no se piden todas. */
const DWELL_MS = 150;

/** El círculo de una persona: sus iniciales y, encima, su foto o el logotipo de su dominio cuando los hay. */
export function Avatar({ of, small }: { of: Address | null | undefined; small?: boolean }) {
  const address = of?.address.trim().toLowerCase() ?? "";
  const ref = useRef<HTMLSpanElement>(null);
  const image = useSyncExternalStore(onSenderImage, () => (address ? senderImage(address) : null));
  const unknown = image === undefined;

  useEffect(() => {
    if (!unknown || !ref.current) return;
    let timer: number | undefined;
    const observer = new IntersectionObserver((entries) => {
      clearTimeout(timer);
      if (entries.at(-1)?.isIntersecting) timer = window.setTimeout(() => askSenderImage(address), DWELL_MS);
    });
    observer.observe(ref.current);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [address, unknown]);

  return (
    <span ref={ref} className={`avatar ${small ? "small" : ""}`} style={{ background: avatarColor(of?.address) }} aria-hidden="true">
      {initials(of)}
      {image && (
        <span className={`avatar-image ${image.kind}`}>
          <img src={image.url} alt="" draggable={false} />
        </span>
      )}
    </span>
  );
}
