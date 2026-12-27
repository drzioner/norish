import { useViewport } from "@/hooks/use-viewport";

/**
 * The library's column count from the window width, at Tailwind's `sm` and `lg`
 * breakpoints: 2 on phones, 3 on tablets, 4 on desktops.
 */
export function useContainerColumns(): number {
  return useViewport((width) => (width < 640 ? 2 : width < 1024 ? 3 : 4));
}
