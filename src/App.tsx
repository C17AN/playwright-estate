import { useEffect, useMemo, useState } from "react";
import type { MarketState, Snapshot } from "./types";

const EMPTY_STATE: MarketState = {
  source: {
    name: "",
    url: "",
    note: ""
  },
  lookbackDays: 90,
  watchlist: [],
  snapshots: [],
  regionCatalog: {
    sidoOptions: [],
    sigunguBySido: {}
  },
  sync: {
    intervalMs: 60_000,
    isRefreshing: false,
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastError: null
  }
};

const LOOKBACK_OPTIONS = [30, 90, 180, 365];

function formatManwon(value: number) {
  if (!value) {
    return "데이터 없음";
  }

  const eok = Math.floor(value / 10_000);
  const cheonman = Math.round((value % 10_000) / 1_000);

  if (eok > 0) {
    if (cheonman >= 10) {
      return `${(eok + 1).toLocaleString("ko-KR")}억`;
    }

    if (cheonman === 0) {
      return `${eok.toLocaleString("ko-KR")}억`;
    }

    return `${eok.toLocaleString("ko-KR")}억 ${cheonman.toLocaleString("ko-KR")}천만원`;
  }

  return `${value.toLocaleString("ko-KR")}만원`;
}

function formatPerSqm(value: number) {
  return value ? `${Math.round(value).toLocaleString("ko-KR")}만원/㎡` : "데이터 없음";
}

function formatSignedManwon(value = 0) {
  if (!value) {
    return "변화 없음";
  }
  return `${value > 0 ? "+" : ""}${value.toLocaleString("ko-KR")}만원`;
}

function formatTimestamp(value: string | null) {
  if (!value) {
    return "아직 수집되지 않음";
  }

  return new Intl.DateTimeFormat("ko-KR", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(value));
}

function Sparkline({ snapshot }: { snapshot: Snapshot }) {
  const maxValue = Math.max(...snapshot.monthlySeries.map((point) => point.averagePriceManwon), 1);

  return (
    <div className="sparkline">
      {snapshot.monthlySeries.length === 0 ? (
        <div className="sparkline-empty">최근 월별 집계가 없습니다.</div>
      ) : (
        snapshot.monthlySeries.map((point) => (
          <div className="sparkline-column" key={point.month}>
            <div
              className="sparkline-bar"
              style={{ height: `${Math.max(12, (point.averagePriceManwon / maxValue) * 100)}%` }}
              title={`${point.month} ${formatManwon(point.averagePriceManwon)}`}
            />
            <span>{point.month.slice(5)}</span>
          </div>
        ))
      )}
    </div>
  );
}

function App() {
  const [state, setState] = useState<MarketState>(EMPTY_STATE);
  const [sido, setSido] = useState("");
  const [sigungu, setSigungu] = useState("");
  const [sigunguOptions, setSigunguOptions] = useState<string[]>([]);
  const [selectedRegionKey, setSelectedRegionKey] = useState("");

  useEffect(() => {
    let active = true;

    const load = async () => {
      const [nextState, sidoOptions] = await Promise.all([window.market.getState(), window.market.getSidoOptions()]);
      if (!active) {
        return;
      }

      setState({
        ...nextState,
        regionCatalog: {
          ...nextState.regionCatalog,
          sidoOptions
        }
      });
      setSido((current) => current || sidoOptions[0] || "");
      setSelectedRegionKey((current) => current || nextState.snapshots[0]?.regionKey || "");
    };

    load().catch(() => undefined);

    const unsubscribe = window.market.subscribe((nextState) => {
      if (!active) {
        return;
      }
      setState(nextState);
      setSelectedRegionKey((current) => current || nextState.snapshots[0]?.regionKey || "");
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!sido) {
      setSigunguOptions([]);
      setSigungu("");
      return;
    }

    let active = true;
    window.market
      .getSigunguOptions(sido)
      .then((options) => {
        if (!active) {
          return;
        }
        setSigunguOptions(options);
        setSigungu("");
      })
      .catch(() => {
        if (!active) {
          return;
        }
        setSigunguOptions([]);
      });

    return () => {
      active = false;
    };
  }, [sido]);

  const selectedSnapshot = useMemo(
    () => state.snapshots.find((snapshot) => snapshot.regionKey === selectedRegionKey) ?? state.snapshots[0],
    [selectedRegionKey, state.snapshots]
  );

  const handleAddRegion = async () => {
    if (!sido) {
      return;
    }
    await window.market.addWatchRegion({ sido, sigungu });
  };

  return (
    <main className="app-shell">
      <section className="hero-panel">
        <div className="hero-copy">
          <p className="eyebrow">Korea Estate Monitor</p>
          <h1>지역별 실거래 시세를 1분 주기로 다시 집계합니다.</h1>
          <p className="hero-description">
            공식 실거래가 CSV를 Playwright로 수집하고, 최근 {state.lookbackDays}일 기준 평균가와 거래 밀도를 한 화면에서 확인합니다.
          </p>
        </div>
        <div className="hero-actions">
          <button className="primary-button" onClick={() => window.market.refreshAll()} disabled={state.sync.isRefreshing}>
            {state.sync.isRefreshing ? "새로고침 중..." : "전체 즉시 새로고침"}
          </button>
          <a className="ghost-link" href={state.source.url} target="_blank" rel="noreferrer">
            원본 데이터 열기
          </a>
        </div>
        <div className="status-strip">
          <div>
            <span>최근 성공</span>
            <strong>{formatTimestamp(state.sync.lastSuccessAt)}</strong>
          </div>
          <div>
            <span>자동 갱신</span>
            <strong>{Math.round(state.sync.intervalMs / 1000)}초 간격</strong>
          </div>
          <div>
            <span>데이터 기준</span>
            <strong>{state.source.note || "로딩 중"}</strong>
          </div>
        </div>
      </section>

      <section className="control-panel">
        <div className="panel-header">
          <h2>관심 지역 추가</h2>
          <p>시도와 시군구를 선택해 추적 목록에 넣습니다.</p>
        </div>
        <div className="control-grid">
          <label>
            <span>시도</span>
            <select value={sido} onChange={(event) => setSido(event.target.value)}>
              <option value="">선택하세요</option>
              {state.regionCatalog.sidoOptions.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>시군구</span>
            <select value={sigungu} onChange={(event) => setSigungu(event.target.value)}>
              <option value="">전체</option>
              {sigunguOptions.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>조회 기간</span>
            <select value={state.lookbackDays} onChange={(event) => window.market.setLookbackDays(Number(event.target.value))}>
              {LOOKBACK_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  최근 {option}일
                </option>
              ))}
            </select>
          </label>
          <button className="secondary-button" onClick={handleAddRegion} disabled={!sido}>
            지역 추가
          </button>
        </div>
        {state.sync.lastError ? <p className="error-banner">{state.sync.lastError}</p> : null}
      </section>

      <section className="content-grid">
        <div className="snapshot-grid">
          {state.snapshots.map((snapshot) => (
            <article
              className={`snapshot-card ${selectedSnapshot?.regionKey === snapshot.regionKey ? "selected" : ""}`}
              key={snapshot.regionKey}
              onClick={() => setSelectedRegionKey(snapshot.regionKey)}
            >
              <div className="snapshot-heading">
                <div>
                  <p>{snapshot.label}</p>
                  <h3>{formatManwon(snapshot.averagePriceManwon)}</h3>
                </div>
                <button
                  className="inline-action"
                  onClick={(event) => {
                    event.stopPropagation();
                    window.market.refreshRegion(snapshot.regionKey);
                  }}
                >
                  갱신
                </button>
              </div>
              <div className="snapshot-metrics">
                <div>
                  <span>중앙값</span>
                  <strong>{formatManwon(snapshot.medianPriceManwon)}</strong>
                </div>
                <div>
                  <span>평균 변화</span>
                  <strong className={snapshot.averageDeltaManwon && snapshot.averageDeltaManwon > 0 ? "positive" : "neutral"}>
                    {formatSignedManwon(snapshot.averageDeltaManwon)}
                  </strong>
                </div>
                <div>
                  <span>거래 건수</span>
                  <strong>{snapshot.transactionCount.toLocaleString("ko-KR")}건</strong>
                </div>
                <div>
                  <span>평균 단가</span>
                  <strong>{formatPerSqm(snapshot.averagePricePerSqm)}</strong>
                </div>
              </div>
              <Sparkline snapshot={snapshot} />
              <div className="card-footer">
                <span>최근 계약일 {snapshot.latestContractDate ?? "-"}</span>
                <button
                  className="text-action"
                  onClick={(event) => {
                    event.stopPropagation();
                    window.market.removeWatchRegion(snapshot.regionKey);
                  }}
                >
                  제거
                </button>
              </div>
            </article>
          ))}
        </div>

        <aside className="detail-panel">
          {selectedSnapshot ? (
            <>
              <div className="panel-header">
                <h2>{selectedSnapshot.label}</h2>
                <p>최근 {state.lookbackDays}일 집계 기준</p>
              </div>

              <div className="detail-summary">
                <div>
                  <span>최고 거래가</span>
                  <strong>{formatManwon(selectedSnapshot.highestPriceManwon)}</strong>
                </div>
                <div>
                  <span>최저 거래가</span>
                  <strong>{formatManwon(selectedSnapshot.lowestPriceManwon)}</strong>
                </div>
                <div>
                  <span>마지막 업데이트</span>
                  <strong>{formatTimestamp(selectedSnapshot.updatedAt)}</strong>
                </div>
              </div>

              <section className="detail-section">
                <div className="section-title-row">
                  <h3>거래가 많이 잡힌 단지</h3>
                  <span>상위 5개</span>
                </div>
                <div className="list-table">
                  {selectedSnapshot.topComplexes.length === 0 ? (
                    <p className="empty-copy">집계 가능한 단지가 없습니다.</p>
                  ) : (
                    selectedSnapshot.topComplexes.map((item) => (
                      <div className="row" key={item.name}>
                        <div>
                          <strong>{item.name}</strong>
                          <span>{item.count}건</span>
                        </div>
                        <strong>{formatManwon(item.averagePriceManwon)}</strong>
                      </div>
                    ))
                  )}
                </div>
              </section>

              <section className="detail-section">
                <div className="section-title-row">
                  <h3>최근 거래</h3>
                  <span>최신 8건</span>
                </div>
                <div className="transaction-table">
                  {selectedSnapshot.recentTransactions.length === 0 ? (
                    <p className="empty-copy">표시할 거래가 없습니다.</p>
                  ) : (
                    selectedSnapshot.recentTransactions.map((item, index) => (
                      <div className="transaction-row" key={`${item.apartmentName}-${item.contractDate}-${index}`}>
                        <div>
                          <strong>{item.apartmentName || "단지명 미상"}</strong>
                          <span>{item.address || "주소 정보 없음"}</span>
                        </div>
                        <div>
                          <strong>{formatManwon(item.amountManwon)}</strong>
                          <span>
                            {item.contractDate ?? "-"} · {item.areaSqm ? `${item.areaSqm.toFixed(1)}㎡` : "면적 미상"}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </>
          ) : (
            <div className="empty-state">
              <h2>첫 수집을 기다리는 중입니다.</h2>
              <p>왼쪽에서 지역을 추가하거나 전체 새로고침을 실행해 주세요.</p>
            </div>
          )}
        </aside>
      </section>
    </main>
  );
}

export default App;
