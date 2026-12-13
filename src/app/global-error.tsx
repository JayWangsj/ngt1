"use client";
import { useSyncExternalStore } from "react";
import { LanguageProvider } from "@/components/language";
import { DatabaseConnectionStatus } from "@/components/database-connection-status";
import ErrorPage from "./error";

export default function GlobalError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const locale = useSyncExternalStore<"it" | "zh">(
    () => () => {},
    () =>
      /(?:^|;\s*)ngt-locale=zh(?:;|$)/.test(document.cookie) ? "zh" : "it",
    () => "it",
  );
  return (
    <html lang={locale === "zh" ? "zh-CN" : "it"}>
      <body>
        <LanguageProvider initial={locale} key={locale}>
          <DatabaseConnectionStatus />
          <ErrorPage {...props} />
        </LanguageProvider>
      </body>
    </html>
  );
}
