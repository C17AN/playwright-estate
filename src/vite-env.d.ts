/// <reference types="vite/client" />

import type { MarketApi } from "./types";

declare global {
  interface Window {
    market: MarketApi;
  }
}
