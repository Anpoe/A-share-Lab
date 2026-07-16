import type { Metadata } from "next";
import BacktestWorkbench from "./BacktestWorkbench";

export const metadata: Metadata = {
  title: "A股策略实验室",
  description: "用于手动调试与自动遍历入场参数的本地A股回测工具。",
};

export default function Home() {
  return <BacktestWorkbench />;
}
