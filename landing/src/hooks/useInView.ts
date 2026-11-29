import { useEffect, useRef, useState, type RefObject } from 'react';

interface InViewOptions {
  /** Stop observing after the first time the element is seen. */
  once?: boolean;
  rootMargin?: string;
  threshold?: number;
}

/** Reports whether the referenced element is in the viewport. */
export function useInView<T extends Element>(options: InViewOptions = {}): [RefObject<T | null>, boolean] {
  const { once = false, rootMargin = '0px', threshold = 0 } = options;
  const ref = useRef<T | null>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        setInView(entry.isIntersecting);
        if (entry.isIntersecting && once) observer.disconnect();
      },
      { rootMargin, threshold },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [once, rootMargin, threshold]);

  return [ref, inView];
}
