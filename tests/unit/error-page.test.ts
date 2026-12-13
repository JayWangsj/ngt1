import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("@/components/language", () => ({
  useMessages: () => ({
    errorTitle: "无法加载数据",
    connectionError: "连接失败",
    retry: "重试",
    exportDiagnostics: "导出诊断报告",
  }),
}));
vi.mock("@/components/forms", () => ({
  FormDialog: () => null,
  DialogBody: () => null,
  DialogFooter: () => null,
}));
import ErrorPage from "@/app/error";

it("keeps retry and diagnostic export accessible on the data error screen", () => {
  const html = renderToStaticMarkup(
    createElement(ErrorPage, { error: new Error("offline"), reset: vi.fn() }),
  );
  expect(html).toContain("无法加载数据");
  expect(html).toContain("重试</button>");
  expect(html).toContain("导出诊断报告</button>");
});
