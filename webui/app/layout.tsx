import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "A股策略实验室",
  description: "A股入场条件回测与参数组合遍历工具",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
