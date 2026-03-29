export type Region = {
  sido: string;
  sigungu: string;
};

export type TopComplex = {
  name: string;
  count: number;
  averagePriceManwon: number;
};

export type MonthlySeriesPoint = {
  month: string;
  averagePriceManwon: number;
  count: number;
};

export type Transaction = {
  regionLabel: string;
  contractDate: string | null;
  amountManwon: number;
  areaSqm: number;
  floor: string;
  apartmentName: string;
  address: string;
};

export type Snapshot = {
  regionKey: string;
  label: string;
  updatedAt: string;
  transactionCount: number;
  averagePriceManwon: number;
  medianPriceManwon: number;
  highestPriceManwon: number;
  lowestPriceManwon: number;
  averagePricePerSqm: number;
  averageDeltaManwon?: number;
  latestContractDate: string | null;
  topComplexes: TopComplex[];
  monthlySeries: MonthlySeriesPoint[];
  recentTransactions: Transaction[];
};

export type MarketState = {
  source: {
    name: string;
    url: string;
    note: string;
  };
  lookbackDays: number;
  watchlist: string[];
  snapshots: Snapshot[];
  regionCatalog: {
    sidoOptions: string[];
    sigunguBySido: Record<string, string[]>;
  };
  sync: {
    intervalMs: number;
    isRefreshing: boolean;
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
  };
};

export type MarketApi = {
  getState: () => Promise<MarketState>;
  getSidoOptions: () => Promise<string[]>;
  getSigunguOptions: (sido: string) => Promise<string[]>;
  addWatchRegion: (region: Region) => Promise<MarketState>;
  removeWatchRegion: (regionKey: string) => Promise<MarketState>;
  refreshAll: () => Promise<MarketState>;
  refreshRegion: (regionKey: string) => Promise<MarketState>;
  setLookbackDays: (days: number) => Promise<MarketState>;
  subscribe: (listener: (state: MarketState) => void) => () => void;
};
