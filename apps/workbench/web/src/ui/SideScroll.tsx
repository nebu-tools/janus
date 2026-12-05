// A table that is wider than its place scrolls sideways in here. Cells with the class `stay`
// keep their place at the left while the rest moves under them. A shadow at an edge says that
// more lies beyond it: at the right edge of the box, and at the right edge of the cells that
// stay once something has moved under them.
import { useLayoutEffect, useRef, useState } from "react";
import type { HTMLAttributes, ReactNode } from "react";

interface Props extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

/** Which sides of a scrolled box hide something. A pixel of rounding hides nothing. */
export function hiddenSides(scrollLeft: number, clientWidth: number, scrollWidth: number) {
  return { left: scrollLeft > 1, right: scrollLeft + clientWidth < scrollWidth - 1 };
}

export function SideScroll({ children, className, ...rest }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const look = () => {
      const now = hiddenSides(element.scrollLeft, element.clientWidth, element.scrollWidth);
      setMore((was) => (was.left === now.left && was.right === now.right ? was : now));
    };
    look();
    // The box changes its width with the window, and what it holds with its rows.
    const observer = new ResizeObserver(look);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    element.addEventListener("scroll", look, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", look);
    };
  }, []);

  return (
    <div
      className={`sidescroll${className ? ` ${className}` : ""}`}
      data-more-left={more.left ? true : undefined}
      data-more-right={more.right ? true : undefined}
    >
      <div ref={box} className="sidescroll-box" {...rest}>
        {children}
      </div>
    </div>
  );
}
