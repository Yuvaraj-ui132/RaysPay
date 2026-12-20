import React, { useEffect, useRef, useState } from "react";

function prefersReducedMotion() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export default function AnimatedNumber({ value, format, className = "" }) {
  const numericValue = Number(value ?? 0);
  const [displayValue, setDisplayValue] = useState(numericValue);
  const [flashing, setFlashing] = useState(false);
  const prevRef = useRef(numericValue);

  useEffect(() => {
    const startVal = prevRef.current;
    const endVal = numericValue;
    if (startVal === endVal) {
      return undefined;
    }
    prevRef.current = endVal;

    setFlashing(true);
    const flashTimer = setTimeout(() => setFlashing(false), 650);

    if (prefersReducedMotion()) {
      setDisplayValue(endVal);
      return () => clearTimeout(flashTimer);
    }

    const durationMs = 280;
    const startTime = performance.now();
    let frameId = 0;

    const tick = (now) => {
      const progress = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayValue(Math.round(startVal + (endVal - startVal) * eased));
      if (progress < 1) {
        frameId = requestAnimationFrame(tick);
      }
    };

    frameId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frameId);
      clearTimeout(flashTimer);
    };
  }, [numericValue]);

  const combinedClass = flashing ? `${className} value-flash`.trim() : className;
  return <span className={`tabular-nums ${combinedClass}`.trim()}>{format(displayValue)}</span>;
}
