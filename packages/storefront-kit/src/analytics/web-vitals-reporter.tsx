"use client";

import { useEffect, useRef } from "react";
import { onCLS, onINP, onLCP, type Metric } from "web-vitals";
import { storeApiPath } from "../store-scope";

// Types
interface WebVitalsPayload {
  metrics: Array<{
    metric_name: string;
    metric_value: number;
    metric_rating: "good" | "needs-improvement" | "poor";
    page_url: string;
    page_type?: string;
    device_type?: string;
    browser?: string;
    user_agent?: string;
    navigation_type?: string;
    connection_type?: string;
    session_id: string;
    is_first_visit: boolean;
  }>;
}

/** Props of {@link WebVitalsReporter}. */
export interface WebVitalsReporterProps {
  /** The store's ref. */
  storeRef: string;
  /** Share of visits to report, 0 to 1. Defaults to 1; 0 turns it off. */
  sampleRate?: number;
  /** Metrics to collect before sending. Defaults to 10. */
  batchSize?: number;
  /** Longest wait before sending, in milliseconds. Defaults to 5000. */
  flushInterval?: number;
}

/**
 * Sends one batch through the store's same-origin proxy, which adds the
 * secret key the API asks for on this route.
 */
export async function sendWebVitals(
  storeRef: string,
  payload: WebVitalsPayload
): Promise<void> {
  try {
    await fetch(
      `${storeApiPath(storeRef, "backend")}/storefront/stores/${encodeURIComponent(storeRef)}/web-vitals`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        keepalive: true, // Ensures request completes even if page unloads
      }
    );
  } catch (error) {
    console.error("Failed to send Web Vitals:", error);
  }
}

/** The page type of a pathname, with any `/store/<ref>` prefix removed. */
export function pageTypeOf(path: string): string {
  const cleanPath = path.replace(/^\/store\/[^/]+/, "");

  if (cleanPath === "/" || cleanPath === "") return "home";
  if (cleanPath.startsWith("/products/")) return "product";
  if (cleanPath.startsWith("/collections/")) return "collection";
  if (cleanPath.startsWith("/categories/")) return "category";
  if (cleanPath.startsWith("/cart")) return "cart";
  if (cleanPath.startsWith("/checkout")) return "checkout";
  if (cleanPath.startsWith("/search")) return "search";
  if (cleanPath.startsWith("/blog/")) return "blog";
  if (cleanPath.startsWith("/account")) return "account";
  return "other";
}

/**
 * Reports Core Web Vitals (LCP, INP, CLS) to the store's analytics in the
 * dashboard. Render it once in the store layout; it shows nothing.
 *
 * @example
 * ```tsx
 * <WebVitalsReporter storeRef={storeRef} sampleRate={0.1} />
 * ```
 */

export function WebVitalsReporter({
  storeRef,
  sampleRate = 1.0, // 100% by default, reduce to 0.1 for high-traffic sites
  batchSize = 10,
  flushInterval = 5000, // 5 seconds
}: WebVitalsReporterProps) {
  // The page these metrics belong to: the one the browser loaded. Read once,
  // since web-vitals measures a page load, not each client-side navigation.
  const pagePath = useRef("/");
  const metricsBuffer = useRef<WebVitalsPayload["metrics"]>([]);
  const flushTimer = useRef<NodeJS.Timeout | null>(null);
  const sessionId = useRef<string>("");
  const isFirstVisit = useRef(true);
  const shouldTrack = useRef(Math.random() < sampleRate);

  // Generate session ID once per session
  useEffect(() => {
    if (typeof window !== "undefined") {
      const existing = sessionStorage.getItem("cwv_session_id");
      if (existing) {
        sessionId.current = existing;
        isFirstVisit.current = false;
      } else {
        sessionId.current = crypto.randomUUID();
        sessionStorage.setItem("cwv_session_id", sessionId.current);
        isFirstVisit.current = true;
      }
    }
  }, []);

  // Parse device type from user agent
  const getDeviceType = (): string => {
    if (typeof window === "undefined") return "unknown";
    const ua = navigator.userAgent;
    if (/(tablet|ipad|playbook|silk)|(android(?!.*mobi))/i.test(ua)) {
      return "tablet";
    }
    if (
      /Mobile|Android|iP(hone|od)|IEMobile|BlackBerry|Kindle|Silk-Accelerated|(hpw|web)OS|Opera M(obi|ini)/.test(
        ua
      )
    ) {
      return "mobile";
    }
    return "desktop";
  };

  // Parse browser from user agent (simple version)
  const getBrowser = (): string => {
    if (typeof window === "undefined") return "unknown";
    const ua = navigator.userAgent;
    if (ua.includes("Firefox/")) return "Firefox";
    if (ua.includes("Edg/")) return "Edge";
    if (ua.includes("Chrome/")) return "Chrome";
    if (ua.includes("Safari/") && !ua.includes("Chrome")) return "Safari";
    return "Other";
  };

  // Get navigation type
  const getNavigationType = (): string => {
    if (typeof window === "undefined" || !("performance" in window))
      return "unknown";
    const navEntry = performance.getEntriesByType(
      "navigation"
    )[0] as PerformanceNavigationTiming;
    return navEntry?.type || "unknown";
  };

  // Get connection type (if available)
  const getConnectionType = (): string | undefined => {
    if (typeof window === "undefined") return undefined;
    const nav =
      (navigator as any).connection ||
      (navigator as any).mozConnection ||
      (navigator as any).webkitConnection;
    return nav?.effectiveType;
  };

  // Flush metrics to API
  const flushMetrics = async () => {
    if (metricsBuffer.current.length === 0) return;

    const payload: WebVitalsPayload = {
      metrics: [...metricsBuffer.current],
    };

    // Clear buffer immediately to avoid duplicates
    metricsBuffer.current = [];

    await sendWebVitals(storeRef, payload);
  };

  // Add metric to buffer
  const bufferMetric = (metric: Metric) => {
    if (!shouldTrack.current) return;

    metricsBuffer.current.push({
      metric_name: metric.name,
      metric_value: metric.value,
      metric_rating: metric.rating,
      page_url: pagePath.current,
      page_type: pageTypeOf(pagePath.current),
      device_type: getDeviceType(),
      browser: getBrowser(),
      user_agent:
        typeof window !== "undefined" ? navigator.userAgent : undefined,
      navigation_type: getNavigationType(),
      connection_type: getConnectionType(),
      session_id: sessionId.current,
      is_first_visit: isFirstVisit.current,
    });

    // Reset first visit flag after first metric
    if (isFirstVisit.current) {
      isFirstVisit.current = false;
    }

    // Flush if buffer is full
    if (metricsBuffer.current.length >= batchSize) {
      flushMetrics();
    } else {
      // Schedule flush
      if (flushTimer.current) clearTimeout(flushTimer.current);
      flushTimer.current = setTimeout(flushMetrics, flushInterval);
    }
  };

  // Set up Web Vitals listeners
  useEffect(() => {
    if (!shouldTrack.current) return;

    pagePath.current = window.location.pathname;
    onCLS(bufferMetric);
    onINP(bufferMetric);
    onLCP(bufferMetric);

    // Flush on page visibility change (tab switch, page close)
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushMetrics();
      }
    };

    // Flush on page unload
    const handleBeforeUnload = () => {
      flushMetrics();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      if (flushTimer.current) clearTimeout(flushTimer.current);
      // Final flush on unmount
      flushMetrics();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeRef]);

  return null; // No UI rendered
}
