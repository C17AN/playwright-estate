const fs = require("node:fs/promises");
const syncFs = require("node:fs");
const path = require("node:path");
const EventEmitter = require("node:events");
const dayjs = require("dayjs");
const { chromium } = require("playwright");
const { parse } = require("csv-parse/sync");
const iconv = require("iconv-lite");

const CACHE_FILE_NAME = "market-cache.json";
const SCRAPE_URL = "https://rt.molit.go.kr/pt/xls/xls.do";
const AUTO_REFRESH_MS = 60_000;
const DEFAULT_LOOKBACK_DAYS = 90;
const DEFAULT_WATCHLIST = [
  { sido: "서울특별시", sigungu: "" },
  { sido: "경기도", sigungu: "성남시 분당구" },
  { sido: "부산광역시", sigungu: "해운대구" }
];

class RealEstateService extends EventEmitter {
  constructor({ userDataPath }) {
    super();
    this.cachePath = path.join(userDataPath, CACHE_FILE_NAME);
    this.browser = null;
    this.refreshTimer = null;
    this.state = {
      source: {
        name: "국토교통부 실거래가 공개시스템",
        url: SCRAPE_URL,
        note: "자료제공 CSV 기준, 계약일 기반 실거래 데이터"
      },
      lookbackDays: DEFAULT_LOOKBACK_DAYS,
      watchlist: DEFAULT_WATCHLIST.map((region) => this.toRegionKey(region)),
      snapshots: [],
      regionCatalog: {
        sidoOptions: [],
        sigunguBySido: {}
      },
      sync: {
        intervalMs: AUTO_REFRESH_MS,
        isRefreshing: false,
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastError: null
      }
    };
  }

  async init() {
    await this.loadCache();
    this.startAutoRefresh();
    this.emitUpdate();
  }

  async shutdown() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }

    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
  }

  getState() {
    return {
      ...this.state,
      snapshots: [...this.state.snapshots].sort((left, right) => {
        const leftValue = left.averagePriceManwon ?? 0;
        const rightValue = right.averagePriceManwon ?? 0;
        return rightValue - leftValue;
      })
    };
  }

  async getSidoOptions() {
    if (this.state.regionCatalog.sidoOptions.length > 0) {
      return this.state.regionCatalog.sidoOptions;
    }

    const sidoOptions = await this.withPreparedPage(async (page) => {
      const options = await this.readSelectOptions(page, "#srhSidoCd");
      return options.filter((option) => option.text !== "전체").map((option) => option.text);
    });

    this.state.regionCatalog.sidoOptions = sidoOptions;
    await this.saveCache();
    this.emitUpdate();
    return sidoOptions;
  }

  async getSigunguOptions(sido) {
    if (!sido) {
      return [];
    }

    const cached = this.state.regionCatalog.sigunguBySido[sido];
    if (cached) {
      return cached;
    }

    const sigunguOptions = await this.withPreparedPage(async (page) => {
      await this.selectRegion(page, { sido, sigungu: "" });
      const options = await this.readSelectOptions(page, "#srhSggCd");
      return options.filter((option) => option.text !== "전체").map((option) => option.text);
    });

    this.state.regionCatalog.sigunguBySido = {
      ...this.state.regionCatalog.sigunguBySido,
      [sido]: sigunguOptions
    };
    await this.saveCache();
    this.emitUpdate();
    return sigunguOptions;
  }

  async setLookbackDays(days) {
    const nextDays = Number(days);
    if (![30, 90, 180, 365].includes(nextDays)) {
      throw new Error("지원하지 않는 조회 기간입니다.");
    }

    this.state.lookbackDays = nextDays;
    await this.saveCache();
    this.emitUpdate();
    return this.refreshAll();
  }

  async addWatchRegion(region) {
    const normalized = this.normalizeRegion(region);
    const regionKey = this.toRegionKey(normalized);

    if (!normalized.sido) {
      throw new Error("시도를 먼저 선택해 주세요.");
    }

    if (this.state.watchlist.includes(regionKey)) {
      return this.getState();
    }

    this.state.watchlist = [...this.state.watchlist, regionKey];
    await this.saveCache();
    this.emitUpdate();
    await this.refreshRegion(regionKey);
    return this.getState();
  }

  async removeWatchRegion(regionKey) {
    this.state.watchlist = this.state.watchlist.filter((key) => key !== regionKey);
    this.state.snapshots = this.state.snapshots.filter((snapshot) => snapshot.regionKey !== regionKey);
    await this.saveCache();
    this.emitUpdate();
    return this.getState();
  }

  async refreshAll() {
    if (this.state.sync.isRefreshing || this.state.watchlist.length === 0) {
      return this.getState();
    }

    this.state.sync.isRefreshing = true;
    this.state.sync.lastAttemptAt = new Date().toISOString();
    this.state.sync.lastError = null;
    this.emitUpdate();

    try {
      for (const regionKey of this.state.watchlist) {
        const snapshot = await this.fetchRegionSnapshot(this.fromRegionKey(regionKey));
        this.upsertSnapshot(snapshot);
      }

      this.state.sync.lastSuccessAt = new Date().toISOString();
      await this.saveCache();
      return this.getState();
    } catch (error) {
      this.state.sync.lastError = error instanceof Error ? error.message : String(error);
      await this.saveCache();
      return this.getState();
    } finally {
      this.state.sync.isRefreshing = false;
      this.emitUpdate();
    }
  }

  async refreshRegion(regionKey) {
    if (this.state.sync.isRefreshing) {
      return this.getState();
    }

    this.state.sync.isRefreshing = true;
    this.state.sync.lastAttemptAt = new Date().toISOString();
    this.state.sync.lastError = null;
    this.emitUpdate();

    try {
      const snapshot = await this.fetchRegionSnapshot(this.fromRegionKey(regionKey));
      this.upsertSnapshot(snapshot);
      this.state.sync.lastSuccessAt = new Date().toISOString();
      await this.saveCache();
      return this.getState();
    } catch (error) {
      this.state.sync.lastError = error instanceof Error ? error.message : String(error);
      await this.saveCache();
      return this.getState();
    } finally {
      this.state.sync.isRefreshing = false;
      this.emitUpdate();
    }
  }

  normalizeRegion(region) {
    return {
      sido: String(region?.sido ?? "").trim(),
      sigungu: String(region?.sigungu ?? "").trim()
    };
  }

  toRegionKey(region) {
    const normalized = this.normalizeRegion(region);
    return `${normalized.sido}||${normalized.sigungu}`;
  }

  fromRegionKey(regionKey) {
    const [sido = "", sigungu = ""] = String(regionKey).split("||");
    return { sido, sigungu };
  }

  upsertSnapshot(snapshot) {
    const previous = this.state.snapshots.find((item) => item.regionKey === snapshot.regionKey);
    const nextSnapshot = {
      ...snapshot,
      averageDeltaManwon: previous ? snapshot.averagePriceManwon - previous.averagePriceManwon : 0
    };

    this.state.snapshots = [
      ...this.state.snapshots.filter((item) => item.regionKey !== snapshot.regionKey),
      nextSnapshot
    ];
  }

  startAutoRefresh() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
    }

    this.refreshTimer = setInterval(() => {
      this.refreshAll().catch(() => undefined);
    }, AUTO_REFRESH_MS);
  }

  async loadCache() {
    try {
      const raw = await fs.readFile(this.cachePath, "utf8");
      const parsed = JSON.parse(raw);
      this.state = {
        ...this.state,
        ...parsed,
        regionCatalog: {
          ...this.state.regionCatalog,
          ...(parsed.regionCatalog ?? {})
        },
        sync: {
          ...this.state.sync,
          ...(parsed.sync ?? {}),
          isRefreshing: false
        }
      };
    } catch (error) {
      if (error && error.code !== "ENOENT") {
        this.state.sync.lastError = "캐시 파일을 읽지 못했습니다.";
      }
    }
  }

  async saveCache() {
    const serializableState = {
      ...this.state,
      sync: {
        ...this.state.sync,
        isRefreshing: false
      }
    };

    await fs.mkdir(path.dirname(this.cachePath), { recursive: true });
    await fs.writeFile(this.cachePath, JSON.stringify(serializableState, null, 2), "utf8");
  }

  emitUpdate() {
    this.emit("updated", this.getState());
  }

  async ensureBrowser() {
    if (this.browser) {
      return this.browser;
    }

    const launchVariants = [{ headless: true, channel: "chrome" }];
    const bundledExecutable = this.findBundledChromiumExecutable();
    if (bundledExecutable) {
      launchVariants.push({ headless: true, executablePath: bundledExecutable });
    }
    launchVariants.push({ headless: true });

    let lastError = null;
    for (const options of launchVariants) {
      try {
        this.browser = await chromium.launch(options);
        return this.browser;
      } catch (error) {
        lastError = error;
      }
    }

    if (lastError instanceof Error && lastError.message.includes("Executable doesn't exist")) {
      throw new Error("Playwright 브라우저가 설치되지 않았습니다. `npm run playwright:install` 후 다시 실행해 주세요.");
    }

    throw lastError;
  }

  findBundledChromiumExecutable() {
    try {
      const basePath = path.join(process.env.LOCALAPPDATA ?? "", "ms-playwright");
      const chromiumDirs = syncFs
        .readdirSync(basePath, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^chromium-\d+$/.test(entry.name))
        .map((entry) => entry.name)
        .sort((left, right) => Number(right.split("-")[1]) - Number(left.split("-")[1]));

      for (const dirName of chromiumDirs) {
        const executablePath = path.join(basePath, dirName, "chrome-win64", "chrome.exe");
        if (syncFs.existsSync(executablePath)) {
          return executablePath;
        }
      }

      return null;
    } catch (_error) {
      return null;
    }
  }

  async withPreparedPage(work) {
    const browser = await this.ensureBrowser();
    const page = await browser.newPage({
      locale: "ko-KR"
    });

    try {
      await page.goto(SCRAPE_URL, {
        waitUntil: "domcontentloaded",
        timeout: 60_000
      });
      await page.waitForTimeout(1_500);
      return await work(page);
    } finally {
      await page.close();
    }
  }

  async readSelectOptions(page, selector) {
    return page.locator(`${selector} option`).evaluateAll((options) =>
      options.map((option) => ({
        text: (option.textContent ?? "").replace(/\s+/g, " ").trim(),
        value: option.value
      }))
    );
  }

  async selectRegion(page, region) {
    const normalized = this.normalizeRegion(region);
    const sidoOptions = await this.readSelectOptions(page, "#srhSidoCd");
    const sidoOption = sidoOptions.find((option) => option.text === normalized.sido);

    if (!sidoOption) {
      throw new Error(`${normalized.sido} 지역을 찾지 못했습니다.`);
    }

    await page.locator("#srhSidoCd").selectOption(sidoOption.value);
    await page.waitForFunction(() => document.querySelector("#srhSggCd")?.options.length > 0, null, {
      timeout: 10_000
    });

    if (!normalized.sigungu) {
      return;
    }

    await page.waitForFunction(() => document.querySelector("#srhSggCd")?.options.length > 1, null, {
      timeout: 10_000
    });

    const sigunguOptions = await this.readSelectOptions(page, "#srhSggCd");
    const sigunguOption = sigunguOptions.find((option) => option.text === normalized.sigungu);

    if (!sigunguOption) {
      throw new Error(`${normalized.sido} ${normalized.sigungu} 지역을 찾지 못했습니다.`);
    }

    await page.locator("#srhSggCd").selectOption(sigunguOption.value);
    await page.waitForTimeout(1_000);
  }

  async fetchRegionSnapshot(region) {
    const normalized = this.normalizeRegion(region);
    const startDate = dayjs().subtract(this.state.lookbackDays - 1, "day").format("YYYY-MM-DD");
    const endDate = dayjs().format("YYYY-MM-DD");
    const rows = await this.downloadCsvRows({
      ...normalized,
      startDate,
      endDate
    });

    const filteredRows = rows
      .map((row) => this.mapTransactionRow(row))
      .filter(Boolean)
      .sort((left, right) => (right.contractDate ?? "").localeCompare(left.contractDate ?? ""));

    if (filteredRows.length === 0) {
      return {
        regionKey: this.toRegionKey(normalized),
        label: normalized.sigungu ? `${normalized.sido} ${normalized.sigungu}` : normalized.sido,
        updatedAt: new Date().toISOString(),
        transactionCount: 0,
        averagePriceManwon: 0,
        medianPriceManwon: 0,
        highestPriceManwon: 0,
        lowestPriceManwon: 0,
        averagePricePerSqm: 0,
        latestContractDate: null,
        topComplexes: [],
        monthlySeries: [],
        recentTransactions: []
      };
    }

    const amounts = filteredRows.map((row) => row.amountManwon).sort((left, right) => left - right);
    const averagePriceManwon = Math.round(amounts.reduce((sum, value) => sum + value, 0) / amounts.length);
    const middleIndex = Math.floor(amounts.length / 2);
    const medianPriceManwon =
      amounts.length % 2 === 0 ? Math.round((amounts[middleIndex - 1] + amounts[middleIndex]) / 2) : amounts[middleIndex];
    const highestPriceManwon = amounts[amounts.length - 1];
    const lowestPriceManwon = amounts[0];
    const areaRows = filteredRows.filter((row) => row.areaSqm > 0);
    const averagePricePerSqm =
      areaRows.length > 0
        ? Math.round(areaRows.reduce((sum, row) => sum + row.amountManwon / row.areaSqm, 0) / areaRows.length)
        : 0;

    return {
      regionKey: this.toRegionKey(normalized),
      label: normalized.sigungu ? `${normalized.sido} ${normalized.sigungu}` : normalized.sido,
      updatedAt: new Date().toISOString(),
      transactionCount: filteredRows.length,
      averagePriceManwon,
      medianPriceManwon,
      highestPriceManwon,
      lowestPriceManwon,
      averagePricePerSqm,
      latestContractDate: filteredRows[0].contractDate,
      topComplexes: this.buildTopComplexes(filteredRows),
      monthlySeries: this.buildMonthlySeries(filteredRows),
      recentTransactions: filteredRows.slice(0, 8)
    };
  }

  async downloadCsvRows({ sido, sigungu, startDate, endDate }) {
    return this.withPreparedPage(async (page) => {
      await page.locator("#srhFromDt").fill(startDate);
      await page.locator("#srhToDt").fill(endDate);
      await this.selectRegion(page, { sido, sigungu });

      const downloadPromise = page.waitForEvent("download", { timeout: 60_000 });
      await page.getByRole("button", { name: /CSV 다운/ }).click();
      const download = await downloadPromise;
      const filePath = await download.path();

      if (!filePath) {
        throw new Error("CSV 파일 다운로드 경로를 확인하지 못했습니다.");
      }

      const buffer = await fs.readFile(filePath);
      const decoded = iconv.decode(buffer, "euc-kr");
      const lines = decoded.split(/\r?\n/);
      const headerIndex = lines.findIndex((line) => line.includes('"NO","시군구"'));

      if (headerIndex === -1) {
        throw new Error("CSV 헤더를 찾지 못했습니다.");
      }

      const csvBody = lines.slice(headerIndex).join("\n");
      return parse(csvBody, {
        columns: true,
        skip_empty_lines: true,
        relax_quotes: true,
        relax_column_count: true,
        bom: true
      });
    });
  }

  mapTransactionRow(row) {
    const amountManwon = this.parseNumeric(row["거래금액(만원)"]);
    if (!amountManwon) {
      return null;
    }

    const yearMonth = String(row["계약년월"] ?? "").replace(/\D/g, "");
    const day = String(row["계약일"] ?? "").replace(/\D/g, "").padStart(2, "0");

    return {
      contractDate: yearMonth.length >= 6 ? `${yearMonth.slice(0, 4)}-${yearMonth.slice(4, 6)}-${day}` : null,
      amountManwon,
      areaSqm: this.parseNumeric(row["전용면적(㎡)"]),
      apartmentName: String(row["단지명"] ?? "").trim(),
      address: String(row["시군구"] ?? "").trim(),
      floor: String(row["층"] ?? "").trim()
    };
  }

  parseNumeric(value) {
    const normalized = String(value ?? "")
      .replace(/[^\d.-]/g, "")
      .trim();

    return normalized ? Number(normalized) : 0;
  }

  buildTopComplexes(rows) {
    const grouped = rows.reduce((map, row) => {
      const key = row.apartmentName || "단지명 미상";
      if (!map[key]) {
        map[key] = [];
      }
      map[key].push(row);
      return map;
    }, {});

    return Object.entries(grouped)
      .map(([name, items]) => ({
        name,
        count: items.length,
        averagePriceManwon: Math.round(items.reduce((sum, item) => sum + item.amountManwon, 0) / items.length)
      }))
      .sort((left, right) => {
        if (right.count !== left.count) {
          return right.count - left.count;
        }
        return right.averagePriceManwon - left.averagePriceManwon;
      })
      .slice(0, 5);
  }

  buildMonthlySeries(rows) {
    const grouped = rows.reduce((map, row) => {
      const monthKey = String(row.contractDate ?? "").slice(0, 7);
      if (!monthKey) {
        return map;
      }

      if (!map[monthKey]) {
        map[monthKey] = [];
      }
      map[monthKey].push(row.amountManwon);
      return map;
    }, {});

    return Object.entries(grouped)
      .map(([month, amounts]) => ({
        month,
        averagePriceManwon: Math.round(amounts.reduce((sum, value) => sum + value, 0) / amounts.length),
        count: amounts.length
      }))
      .sort((left, right) => left.month.localeCompare(right.month))
      .slice(-8);
  }
}

module.exports = {
  RealEstateService
};
