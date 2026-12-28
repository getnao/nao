import http.server
import json
import socketserver
import webbrowser
from functools import partial
from pathlib import Path
from typing import Annotated

from cyclopts import Parameter

from nao_core.config import NaoConfig, resolve_project_path
from nao_core.text_files import read_text
from nao_core.ui import UI

from .case import resolve_output_dir
from .summary import summarize_trends, with_model_summaries

# Default port for the server
DEFAULT_PORT = 8765


def get_html_template() -> str:
    """Return the HTML template for the test results viewer."""
    return """<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>nao Test Results</title>
    <script src="https://unpkg.com/react@18/umd/react.production.min.js" crossorigin></script>
    <script src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js" crossorigin></script>
    <script src="https://unpkg.com/prop-types@15.8.1/prop-types.min.js" crossorigin></script>
    <script src="https://unpkg.com/recharts@2.15.4/umd/Recharts.js" crossorigin></script>
    <script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap" rel="stylesheet">
    <style>
        :root {
            color-scheme: dark;
            --background: oklch(0.145 0.005 270);
            --card: oklch(0.21 0.008 270);
            --muted: oklch(0.27 0.012 270);
            --foreground: oklch(0.984 0.003 247.858);
            --muted-foreground: oklch(0.6 0.015 270);
            --border: oklch(1 0 0 / 10%);
            --border-strong: oklch(1 0 0 / 18%);
            --primary: oklch(0.721 0.157 290.2);
            --success: oklch(0.72 0.18 145);
            --warning: oklch(0.82 0.18 70.08);
            --destructive: oklch(0.704 0.191 22.216);
            --radius: 0.625rem;
            --font-mono: 'Geist Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
        }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        html { scrollbar-gutter: stable; }
        body { font-family: 'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: var(--background); color: var(--foreground); line-height: 1.5; -webkit-font-smoothing: antialiased; }
        button, select { font-family: inherit; }
        .container { max-width: 1400px; margin: 0 auto; padding: 1.5rem; }
        header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1rem; margin-bottom: 1.5rem; padding-bottom: 1.25rem; border-bottom: 1px solid var(--border); }
        h1 { display: flex; align-items: center; gap: 0.625rem; font-size: 1.25rem; font-weight: 600; letter-spacing: -0.01em; }
        h1 .logo { width: 1.75rem; height: 1.75rem; border-radius: 0.5rem; background: var(--primary); color: var(--background); display: inline-flex; align-items: center; justify-content: center; font-size: 0.9375rem; }
        h1 span.subtitle { color: var(--muted-foreground); font-weight: 400; }
        .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; min-height: 2.25rem; margin-bottom: 1.5rem; }
        .toolbar label { color: var(--muted-foreground); font-size: 0.875rem; }
        select { background: var(--card); border: 1px solid var(--border); color: var(--foreground); padding: 0.4375rem 0.75rem; border-radius: calc(var(--radius) - 2px); font-size: 0.875rem; cursor: pointer; max-width: 100%; }
        select:hover { border-color: var(--border-strong); }
        select:focus-visible, button:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
        .summary-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0.75rem; margin-bottom: 1.5rem; }
        .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem 1.125rem; }
        .card-label { font-size: 0.8125rem; color: var(--muted-foreground); margin-bottom: 0.25rem; }
        .card-value { font-size: 1.625rem; font-weight: 600; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
        .card-value.success { color: var(--success); }
        .card-value.error { color: var(--destructive); }
        .card-hint { margin-top: 0.25rem; font-size: 0.8125rem; color: var(--muted-foreground); }
        .delta { font-weight: 500; font-variant-numeric: tabular-nums; }
        .delta.up { color: var(--success); }
        .delta.down { color: var(--destructive); }
        table { width: 100%; border-collapse: separate; border-spacing: 0; background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
        th, td { padding: 0.75rem 1rem; text-align: left; border-bottom: 1px solid var(--border); }
        th { font-weight: 500; font-size: 0.8125rem; color: var(--muted-foreground); }
        tr:last-child td { border-bottom: none; }
        tbody tr:hover td { background: var(--muted); }
        tr.clickable { cursor: pointer; }
        .status { display: inline-flex; align-items: center; gap: 0.375rem; padding: 0.125rem 0.5rem; border-radius: 999px; font-size: 0.75rem; font-weight: 500; }
        .status.pass { background: color-mix(in oklch, var(--success) 15%, transparent); color: var(--success); }
        .status.fail { background: color-mix(in oklch, var(--destructive) 15%, transparent); color: var(--destructive); }
        .model-badge { display: inline-block; padding: 0.125rem 0.5rem; background: var(--muted); border-radius: 0.375rem; font-size: 0.75rem; color: var(--muted-foreground); font-family: var(--font-mono); }
        .model-badge.active { background: color-mix(in oklch, var(--primary) 20%, transparent); color: var(--primary); }
        .section { margin-bottom: 2rem; }
        .section-title { font-size: 0.875rem; font-weight: 500; margin-bottom: 0.75rem; }
        .rate { display: flex; align-items: center; gap: 0.625rem; }
        .rate-value { font-family: var(--font-mono); font-size: 0.8125rem; min-width: 3.25rem; }
        .rate-bar { flex: 1; min-width: 60px; height: 6px; background: var(--muted); border-radius: 3px; overflow: hidden; }
        .rate-fill { height: 100%; background: var(--success); }
        .rate-fill.warn { background: var(--warning); }
        .rate-fill.error { background: var(--destructive); }
        .filters { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-bottom: 1rem; }
        .chip { padding: 0.3125rem 0.75rem; background: var(--card); border: 1px solid var(--border); border-radius: 999px; color: var(--muted-foreground); font-family: var(--font-mono); font-size: 0.8125rem; cursor: pointer; }
        .chip:hover { border-color: var(--border-strong); color: var(--foreground); }
        .chip.active { background: color-mix(in oklch, var(--primary) 18%, transparent); color: var(--primary); border-color: color-mix(in oklch, var(--primary) 45%, transparent); }
        .matrix th, .matrix td { text-align: center; }
        .matrix th:first-child, .matrix td:first-child { text-align: left; }
        .cell-status { cursor: pointer; }
        .mono { font-family: var(--font-mono); font-size: 0.8125rem; }
        .text-muted { color: var(--muted-foreground); }
        .modal-overlay { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.7); backdrop-filter: blur(2px); z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 1rem; }
        .modal { background: var(--card); border: 1px solid var(--border); border-radius: calc(var(--radius) + 4px); width: 100%; max-width: 900px; max-height: 85vh; overflow: hidden; display: flex; flex-direction: column; }
        .modal-header { display: flex; justify-content: space-between; align-items: center; padding: 1rem 1.5rem; border-bottom: 1px solid var(--border); }
        .modal-header h2 { font-size: 1.0625rem; font-weight: 600; }
        .modal-close { background: none; border: none; color: var(--muted-foreground); font-size: 1.5rem; cursor: pointer; padding: 0.25rem; line-height: 1; }
        .modal-close:hover { color: var(--foreground); }
        .modal-body { padding: 1.5rem; overflow-y: auto; }
        .detail-section { margin-bottom: 1.5rem; }
        .detail-section:last-child { margin-bottom: 0; }
        .detail-section h3 { font-size: 0.8125rem; font-weight: 500; color: var(--muted-foreground); margin-bottom: 0.625rem; }
        .detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.75rem; }
        .detail-item { background: var(--muted); padding: 0.75rem; border-radius: calc(var(--radius) - 2px); }
        .detail-item .label { font-size: 0.75rem; color: var(--muted-foreground); margin-bottom: 0.25rem; }
        .detail-item .value { font-weight: 500; }
        pre { background: var(--background); border: 1px solid var(--border); border-radius: calc(var(--radius) - 2px); padding: 1rem; overflow-x: auto; font-family: var(--font-mono); font-size: 0.8125rem; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
        .data-table { width: 100%; border-collapse: collapse; font-size: 0.8125rem; border-radius: 0; }
        .data-table th, .data-table td { padding: 0.5rem 0.75rem; border: 1px solid var(--border); text-align: left; }
        .data-table th { background: var(--muted); font-weight: 500; }
        .tabs { display: inline-flex; gap: 0.125rem; padding: 0.1875rem; background: var(--muted); border-radius: var(--radius); margin-bottom: 1rem; }
        .tab { padding: 0.3125rem 0.875rem; background: transparent; border: none; border-radius: calc(var(--radius) - 3px); color: var(--muted-foreground); cursor: pointer; font-size: 0.875rem; font-weight: 500; }
        .tab:hover { color: var(--foreground); }
        .tab.active { background: var(--card); color: var(--foreground); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3); }
        .empty-state { text-align: center; padding: 4rem 2rem; color: var(--muted-foreground); background: var(--card); border: 1px dashed var(--border-strong); border-radius: var(--radius); }
        .empty-state h2 { font-size: 1rem; font-weight: 500; margin-bottom: 0.375rem; color: var(--foreground); }
        .tool-calls-list { display: flex; flex-direction: column; gap: 0.5rem; }
        .tool-call { background: var(--muted); border: 1px solid var(--border); border-radius: calc(var(--radius) - 2px); overflow: hidden; }
        .tool-call-header { display: flex; align-items: center; gap: 0.75rem; padding: 0.625rem 1rem; cursor: pointer; }
        .tool-call-header:hover { background: color-mix(in oklch, var(--muted) 80%, white 4%); }
        .tool-call-index { background: var(--card); color: var(--muted-foreground); padding: 0.125rem 0.5rem; border-radius: 0.375rem; font-size: 0.75rem; font-family: var(--font-mono); }
        .tool-call-name { font-weight: 500; color: var(--primary); font-family: var(--font-mono); }
        .tool-call-expand { margin-left: auto; color: var(--muted-foreground); font-size: 0.75rem; }
        .tool-call-details { border-top: 1px solid var(--border); padding: 1rem; }
        .tool-call-section { margin-bottom: 1rem; }
        .tool-call-section:last-child { margin-bottom: 0; }
        .tool-call-label { font-size: 0.75rem; font-weight: 500; color: var(--muted-foreground); margin-bottom: 0.5rem; }
        .tool-call-details pre { margin: 0; max-height: 300px; overflow: auto; }
        .chart-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 460px), 1fr)); gap: 0.75rem; }
        .chart-card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem 1rem 0.5rem; min-width: 0; }
        .chart-card-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0.5rem; margin-bottom: 0.75rem; }
        .chart-card-header h2 { font-size: 0.875rem; font-weight: 500; }
        .chart-legend { display: flex; gap: 0.875rem; font-size: 0.75rem; color: var(--muted-foreground); }
        .chart-legend span::before { content: ''; display: inline-block; width: 0.5rem; height: 0.5rem; border-radius: 999px; margin-right: 0.375rem; background: var(--dot); }
        .chart-tooltip { background: var(--card); border: 1px solid var(--border-strong); border-radius: calc(var(--radius) - 2px); padding: 0.5rem 0.75rem; font-size: 0.8125rem; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4); }
        .chart-tooltip-row { display: flex; justify-content: space-between; gap: 1rem; font-variant-numeric: tabular-nums; }
        #recharts_measurement_span { line-height: normal; }
    </style>
</head>
<body>
    <div id="root"></div>
    <script type="text/babel">
        const { useState, useEffect } = React;

        function App() {
            const [files, setFiles] = useState([]);
            const [selectedFile, setSelectedFile] = useState('');
            const [data, setData] = useState(null);
            const [selectedResult, setSelectedResult] = useState(null);
            const [activeTab, setActiveTab] = useState('actual');
            const [view, setView] = useState('results');

            useEffect(() => {
                fetch('/api/files')
                    .then(r => r.json())
                    .then(files => {
                        setFiles(files);
                        if (files.length > 0) {
                            setSelectedFile(files[0]);
                        }
                    })
                    .catch(console.error);
            }, []);

            useEffect(() => {
                if (selectedFile) {
                    fetch('/api/results/' + encodeURIComponent(selectedFile))
                        .then(r => r.json())
                        .then(setData)
                        .catch(console.error);
                }
            }, [selectedFile]);

            return (
                <div className="container">
                    <header>
                        <h1><span className="logo">n</span>nao <span className="subtitle">Tests</span></h1>
                        <div className="tabs" role="tablist" style={{ marginBottom: 0 }}>
                            <button role="tab" aria-selected={view === 'results'} className={'tab ' + (view === 'results' ? 'active' : '')} onClick={() => setView('results')}>Results</button>
                            <button role="tab" aria-selected={view === 'trends'} className={'tab ' + (view === 'trends' ? 'active' : '')} onClick={() => setView('trends')}>Trends</button>
                        </div>
                    </header>

                    {view === 'trends' ? (
                        <Trends />
                    ) : (
                        <>
                            <div className="toolbar">
                                <label htmlFor="result-file">Result file</label>
                                <select id="result-file" value={selectedFile} onChange={e => setSelectedFile(e.target.value)}>
                                    <option value="">Select a file...</option>
                                    {files.map(f => <option key={f} value={f}>{f}</option>)}
                                </select>
                            </div>
                            {data ? (
                                <Results data={data} onSelect={setSelectedResult} />
                            ) : (
                                <div className="empty-state">
                                    <h2>No results loaded</h2>
                                    <p>Select a result file above to view test results.</p>
                                </div>
                            )}
                        </>
                    )}

                    {selectedResult && (
                        <Modal
                            result={selectedResult}
                            activeTab={activeTab}
                            setActiveTab={setActiveTab}
                            onClose={() => setSelectedResult(null)}
                        />
                    )}
                </div>
            );
        }

        function Results({ data, onSelect }) {
            const { summary, results, timestamp } = data;
            const byModel = data.by_model || [];
            const models = byModel.map(m => m.model);
            const multiModel = models.length > 1;
            const [modelFilter, setModelFilter] = useState('all');

            useEffect(() => {
                setModelFilter('all');
            }, [timestamp]);

            const passRate = summary.total > 0 ? Math.round((summary.passed / summary.total) * 100) : 0;
            const visibleResults = modelFilter === 'all' ? results : results.filter(r => r.model === modelFilter);

            return (
                <>
                    <div className="summary-cards">
                        <Card label="Pass Rate" value={passRate + '%'} className={passRate === 100 ? 'success' : passRate < 50 ? 'error' : ''} />
                        <Card label="Passed" value={summary.passed} className="success" />
                        <Card label="Failed" value={summary.failed} className={summary.failed > 0 ? 'error' : ''} />
                        <Card label={multiModel ? 'Total Runs' : 'Total Tests'} value={summary.total} />
                        {multiModel && <Card label="Models" value={models.length} />}
                        <Card label="Total Tokens" value={summary.total_tokens.toLocaleString()} />
                        <Card label="Total Cost" value={'$' + summary.total_cost.toFixed(4)} />
                        <Card label="Duration" value={summary.total_duration_s + 's'} />
                        <Card label="Tool Calls" value={summary.total_tool_calls} />
                    </div>

                    <p className="text-muted" style={{ marginBottom: '2rem', fontSize: '0.875rem' }}>
                        Run at: {new Date(timestamp).toLocaleString()} &bull; Avg duration: {summary.avg_duration_ms}ms &bull; Avg tool calls: {summary.avg_tool_calls}
                    </p>

                    {multiModel && (
                        <>
                            <div className="section">
                                <h2 className="section-title">Performance by Model</h2>
                                <ModelTable byModel={byModel} activeModel={modelFilter} onSelectModel={setModelFilter} />
                            </div>

                            <div className="section">
                                <h2 className="section-title">Pass / Fail by Test and Model</h2>
                                <ModelMatrix results={results} models={models} onSelect={onSelect} />
                            </div>
                        </>
                    )}

                    <div className="section">
                        <h2 className="section-title">{multiModel ? 'Runs' : 'Tests'}</h2>
                        {multiModel && <ModelFilter models={models} active={modelFilter} onChange={setModelFilter} />}
                        <RunTable results={visibleResults} onSelect={onSelect} />
                    </div>
                </>
            );
        }

        const TREND_SCOPES = [
            { id: 'overall', label: 'Overall' },
            { id: 'by_model', label: 'Per model' },
            { id: 'by_test', label: 'Per test' },
        ];
        const TREND_PERIODS = [
            { id: 'all', label: 'All time', days: null },
            { id: '7d', label: 'Last 7 days', days: 7 },
            { id: '30d', label: 'Last 30 days', days: 30 },
            { id: '90d', label: 'Last 90 days', days: 90 },
        ];
        const ACCURACY_LINES = [
            { key: 'pass_rate', name: 'Pass rate', color: 'oklch(0.721 0.157 290.2)' },
            { key: 'strict_pass_rate', name: 'Strict match rate', color: 'oklch(0.7 0.14 184.704)' },
        ];
        const TOKEN_LINES = [{ key: 'avg_tokens', name: 'Avg tokens per run', color: 'oklch(0.82 0.18 70.08)' }];
        const formatPercent = v => v + '%';
        const formatCount = v => Math.round(v).toLocaleString();

        function Trends() {
            const [trends, setTrends] = useState(null);
            const [scope, setScope] = useState('overall');
            const [selectedKey, setSelectedKey] = useState('');
            const [period, setPeriod] = useState('all');

            useEffect(() => {
                fetch('/api/trends')
                    .then(r => r.json())
                    .then(setTrends)
                    .catch(console.error);
            }, []);

            if (!trends) return null;

            const keys = scope === 'overall' ? [] : Object.keys(trends[scope]).sort();
            const activeKey = keys.includes(selectedKey) ? selectedKey : keys[0];
            const scopedPoints = scope === 'overall' ? trends.overall : trends[scope][activeKey] || [];
            const periodDays = TREND_PERIODS.find(p => p.id === period).days;
            const since = periodDays ? Date.now() - periodDays * 24 * 60 * 60 * 1000 : null;
            const points = since ? scopedPoints.filter(p => new Date(p.timestamp).getTime() >= since) : scopedPoints;

            const latest = points[points.length - 1];
            const previous = points[points.length - 2];

            return (
                <>
                    <div className="toolbar">
                        <div className="tabs" role="tablist" aria-label="Trend scope" style={{ marginBottom: 0 }}>
                            {TREND_SCOPES.map(s => (
                                <button key={s.id} role="tab" aria-selected={scope === s.id} className={'tab' + (scope === s.id ? ' active' : '')} onClick={() => setScope(s.id)}>{s.label}</button>
                            ))}
                        </div>
                        {keys.length > 0 && (
                            <select aria-label={scope === 'by_model' ? 'Model' : 'Test'} value={activeKey} onChange={e => setSelectedKey(e.target.value)}>
                                {keys.map(k => <option key={k} value={k}>{k}</option>)}
                            </select>
                        )}
                        <select aria-label="Period" value={period} onChange={e => setPeriod(e.target.value)} style={{ marginLeft: 'auto' }}>
                            {TREND_PERIODS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                        </select>
                    </div>

                    {points.length < 2 ? (
                        <div className="empty-state">
                            <h2>Not enough runs yet</h2>
                            <p>Trends show once at least two saved runs in this period include this selection.</p>
                        </div>
                    ) : (
                        <>
                            <div className="summary-cards">
                                <TrendCard label="Pass rate" value={formatPercent(latest.pass_rate)} delta={latest.pass_rate - previous.pass_rate} unit=" pts" />
                                <TrendCard label="Strict match rate" value={formatPercent(latest.strict_pass_rate)} delta={latest.strict_pass_rate - previous.strict_pass_rate} unit=" pts" />
                                <TrendCard label="Avg tokens per run" value={formatCount(latest.avg_tokens)} delta={latest.avg_tokens - previous.avg_tokens} lowerIsBetter />
                                <Card label="Saved runs" value={points.length} hint={'Latest covers ' + latest.total + ' run(s)'} />
                            </div>
                            <div className="chart-grid">
                                <TrendChart title="Accuracy" points={points} lines={ACCURACY_LINES} domain={[0, 100]} format={formatPercent} />
                                <TrendChart title="Tokens" points={points} lines={TOKEN_LINES} domain={[0, 'auto']} format={formatCount} />
                            </div>
                        </>
                    )}
                </>
            );
        }

        function TrendCard({ label, value, delta, unit = '', lowerIsBetter = false }) {
            const rounded = Math.round(delta * 10) / 10;
            const improved = lowerIsBetter ? rounded < 0 : rounded > 0;
            const tone = rounded === 0 ? '' : improved ? ' up' : ' down';
            const sign = rounded > 0 ? '+' : '';
            return (
                <Card
                    label={label}
                    value={value}
                    hint={<><span className={'delta' + tone}>{sign}{rounded.toLocaleString()}{unit}</span> vs previous run</>}
                />
            );
        }

        function TrendChart({ title, points, lines, domain, format }) {
            const { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip } = Recharts;
            const data = points.map(p => ({ ...p, label: new Date(p.timestamp).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) }));
            const axisTick = { fontSize: 12, fill: 'oklch(0.6 0.015 270)' };

            return (
                <div className="chart-card">
                    <div className="chart-card-header">
                        <h2>{title}</h2>
                        <div className="chart-legend">
                            {lines.map(l => <span key={l.key} style={{ '--dot': l.color }}>{l.name}</span>)}
                        </div>
                    </div>
                    <ResponsiveContainer width="100%" height={240}>
                        <AreaChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -8 }}>
                            <defs>
                                {lines.map(l => (
                                    <linearGradient key={l.key} id={'fill-' + l.key} x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="0%" stopColor={l.color} stopOpacity={0.3} />
                                        <stop offset="100%" stopColor={l.color} stopOpacity={0} />
                                    </linearGradient>
                                ))}
                            </defs>
                            <CartesianGrid stroke="oklch(1 0 0 / 8%)" vertical={false} />
                            <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={false} minTickGap={32} tickMargin={8} />
                            <YAxis tick={axisTick} tickLine={false} axisLine={false} domain={domain} tickFormatter={format} width={56} />
                            <Tooltip content={<TrendTooltip format={format} />} cursor={{ stroke: 'oklch(1 0 0 / 18%)' }} />
                            {lines.map(l => (
                                <Area
                                    key={l.key}
                                    type="monotone"
                                    dataKey={l.key}
                                    name={l.name}
                                    stroke={l.color}
                                    strokeWidth={2}
                                    fill={'url(#fill-' + l.key + ')'}
                                    dot={{ r: 2.5, fill: l.color, strokeWidth: 0 }}
                                    activeDot={{ r: 4, strokeWidth: 0 }}
                                    isAnimationActive={false}
                                />
                            ))}
                        </AreaChart>
                    </ResponsiveContainer>
                </div>
            );
        }

        function TrendTooltip({ active, payload, label, format }) {
            if (!active || !payload || payload.length === 0) return null;
            return (
                <div className="chart-tooltip">
                    <div style={{ marginBottom: '0.25rem', fontWeight: 500 }}>{label}</div>
                    {payload.map(item => (
                        <div key={item.dataKey} className="chart-tooltip-row">
                            <span style={{ color: item.color }}>{item.name}</span>
                            <span>{format(item.value)}</span>
                        </div>
                    ))}
                    <div className="text-muted" style={{ marginTop: '0.25rem' }}>Based on {payload[0].payload.total} run(s)</div>
                </div>
            );
        }

        function ModelTable({ byModel, activeModel, onSelectModel }) {
            return (
                <table>
                    <thead>
                        <tr>
                            <th>Model</th>
                            <th>Pass Rate</th>
                            <th>Passed</th>
                            <th>Failed</th>
                            <th>Tokens</th>
                            <th>Cost</th>
                            <th>Avg Duration</th>
                            <th>Avg Tools</th>
                        </tr>
                    </thead>
                    <tbody>
                        {byModel.map(m => (
                            <tr key={m.model} className="clickable" onClick={() => onSelectModel(activeModel === m.model ? 'all' : m.model)}>
                                <td><span className={'model-badge' + (activeModel === m.model ? ' active' : '')}>{m.model}</span></td>
                                <td><PassRate rate={m.pass_rate} /></td>
                                <td className="mono">{m.passed}/{m.total}</td>
                                <td className="mono">{m.failed}</td>
                                <td className="mono">{m.total_tokens.toLocaleString()}</td>
                                <td className="mono">${m.total_cost.toFixed(4)}</td>
                                <td className="mono">{(m.avg_duration_ms / 1000).toFixed(1)}s</td>
                                <td className="mono">{m.avg_tool_calls}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            );
        }

        function PassRate({ rate }) {
            const tone = rate === 100 ? '' : rate < 50 ? ' error' : ' warn';
            return (
                <div className="rate">
                    <span className="rate-value">{rate}%</span>
                    <div className="rate-bar"><div className={'rate-fill' + tone} style={{ width: rate + '%' }} /></div>
                </div>
            );
        }

        function ModelMatrix({ results, models, onSelect }) {
            const testNames = [...new Set(results.map(r => r.name))];
            const runs = {};
            results.forEach(r => { runs[r.name + '\\u0000' + r.model] = r; });

            return (
                <table className="matrix">
                    <thead>
                        <tr>
                            <th>Test</th>
                            {models.map(m => <th key={m}>{m}</th>)}
                        </tr>
                    </thead>
                    <tbody>
                        {testNames.map(name => (
                            <tr key={name}>
                                <td><strong>{name}</strong></td>
                                {models.map(m => {
                                    const run = runs[name + '\\u0000' + m];
                                    if (!run) return <td key={m} className="text-muted">&mdash;</td>;
                                    return (
                                        <td key={m}>
                                            <span
                                                className={'status cell-status ' + (run.passed ? 'pass' : 'fail')}
                                                title={run.message}
                                                onClick={() => onSelect(run)}
                                            >
                                                {run.passed ? '✓' : '✗'} {((run.duration_ms || 0) / 1000).toFixed(1)}s
                                            </span>
                                        </td>
                                    );
                                })}
                            </tr>
                        ))}
                    </tbody>
                </table>
            );
        }

        function ModelFilter({ models, active, onChange }) {
            return (
                <div className="filters">
                    <button className={'chip' + (active === 'all' ? ' active' : '')} onClick={() => onChange('all')}>All models</button>
                    {models.map(m => (
                        <button key={m} className={'chip' + (active === m ? ' active' : '')} onClick={() => onChange(m)}>{m}</button>
                    ))}
                </div>
            );
        }

        function RunTable({ results, onSelect }) {
            return (
                <table>
                    <thead>
                        <tr>
                            <th>Status</th>
                            <th>Test Name</th>
                            <th>Model</th>
                            <th>Message</th>
                            <th>Tokens</th>
                            <th>Cost</th>
                            <th>Duration</th>
                            <th>Tools</th>
                        </tr>
                    </thead>
                    <tbody>
                        {results.map((r, i) => (
                            <tr key={i} className="clickable" onClick={() => onSelect(r)}>
                                <td><span className={'status ' + (r.passed ? 'pass' : 'fail')}>{r.passed ? '✓ Pass' : '✗ Fail'}</span></td>
                                <td><strong>{r.name}</strong></td>
                                <td><span className="model-badge">{r.model}</span></td>
                                <td className="text-muted">{r.message}</td>
                                <td className="mono">{(r.tokens || 0).toLocaleString()}</td>
                                <td className="mono">${(r.cost || 0).toFixed(4)}</td>
                                <td className="mono">{((r.duration_ms || 0) / 1000).toFixed(1)}s</td>
                                <td className="mono">{r.tool_call_count || 0}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            );
        }

        function Card({ label, value, className = '', hint }) {
            return (
                <div className="card">
                    <div className="card-label">{label}</div>
                    <div className={'card-value ' + className}>{value}</div>
                    {hint && <div className="card-hint">{hint}</div>}
                </div>
            );
        }

        function Modal({ result, activeTab, setActiveTab, onClose }) {
            const details = result.details || {};

            useEffect(() => {
                const handleEsc = e => e.key === 'Escape' && onClose();
                document.addEventListener('keydown', handleEsc);
                return () => document.removeEventListener('keydown', handleEsc);
            }, [onClose]);

            return (
                <div className="modal-overlay" onClick={onClose}>
                    <div className="modal" onClick={e => e.stopPropagation()}>
                        <div className="modal-header">
                            <h2>{result.name}</h2>
                            <button className="modal-close" onClick={onClose}>&times;</button>
                        </div>
                        <div className="modal-body">
                            <div className="detail-section">
                                <h3>Overview</h3>
                                <div className="detail-grid">
                                    <DetailItem label="Status" value={result.passed ? '✓ Passed' : '✗ Failed'} />
                                    <DetailItem label="Model" value={result.model} />
                                    <DetailItem label="Message" value={result.message} />
                                    <DetailItem label="Tokens" value={(result.tokens || 0).toLocaleString()} />
                                    <DetailItem label="Cost" value={'$' + (result.cost || 0).toFixed(4)} />
                                    <DetailItem label="Duration" value={(result.duration_ms || 0) + 'ms'} />
                                    <DetailItem label="Tool Calls" value={result.tool_call_count || 0} />
                                </div>
                            </div>

                            {result.error && (
                                <div className="detail-section">
                                    <h3>Error</h3>
                                    <pre style={{ color: 'var(--destructive)' }}>{result.error}</pre>
                                </div>
                            )}

                            {details.response_text && (
                                <div className="detail-section">
                                    <h3>Response</h3>
                                    <pre>{details.response_text}</pre>
                                </div>
                            )}

                            {details.tool_calls && details.tool_calls.length > 0 && (
                                <div className="detail-section">
                                    <h3>Tool Calls ({details.tool_calls.length})</h3>
                                    <ToolCallsList toolCalls={details.tool_calls} />
                                </div>
                            )}

                            {details.reference_sql && (
                                <div className="detail-section">
                                    <h3>Reference SQL</h3>
                                    <pre>{details.reference_sql}</pre>
                                </div>
                            )}

                            {(details.actual_data || details.expected_data) && (
                                <div className="detail-section">
                                    <h3>Data Comparison</h3>
                                    <div className="tabs">
                                        <button className={'tab ' + (activeTab === 'actual' ? 'active' : '')} onClick={() => setActiveTab('actual')}>Actual</button>
                                        <button className={'tab ' + (activeTab === 'expected' ? 'active' : '')} onClick={() => setActiveTab('expected')}>Expected</button>
                                        {details.comparison && <button className={'tab ' + (activeTab === 'diff' ? 'active' : '')} onClick={() => setActiveTab('diff')}>Diff</button>}
                                    </div>
                                    {activeTab === 'actual' && <DataTable data={details.actual_data} />}
                                    {activeTab === 'expected' && <DataTable data={details.expected_data} />}
                                    {activeTab === 'diff' && details.comparison && <pre>{details.comparison}</pre>}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            );
        }

        function DetailItem({ label, value }) {
            return (
                <div className="detail-item">
                    <div className="label">{label}</div>
                    <div className="value">{value}</div>
                </div>
            );
        }

        function DataTable({ data }) {
            if (!data || data.length === 0) return <p className="text-muted">No data</p>;
            const columns = Object.keys(data[0]);
            return (
                <table className="data-table">
                    <thead>
                        <tr>{columns.map(c => <th key={c}>{c}</th>)}</tr>
                    </thead>
                    <tbody>
                        {data.map((row, i) => (
                            <tr key={i}>{columns.map(c => <td key={c}>{String(row[c] ?? '')}</td>)}</tr>
                        ))}
                    </tbody>
                </table>
            );
        }

        function ToolCallsList({ toolCalls }) {
            const [expanded, setExpanded] = useState({});

            const toggle = (index) => {
                setExpanded(prev => ({ ...prev, [index]: !prev[index] }));
            };

            return (
                <div className="tool-calls-list">
                    {toolCalls.map((tc, i) => (
                        <div key={i} className="tool-call">
                            <div className="tool-call-header" onClick={() => toggle(i)}>
                                <span className="tool-call-index">{i + 1}</span>
                                <span className="tool-call-name">{tc.toolName}</span>
                                <span className="tool-call-expand">{expanded[i] ? '▼' : '▶'}</span>
                            </div>
                            {expanded[i] && (
                                <div className="tool-call-details">
                                    <ToolCallArgs toolCall={tc} />
                                    {tc.result !== undefined && (
                                        <div className="tool-call-section">
                                            <div className="tool-call-label">Result</div>
                                            <pre>{typeof tc.result === 'string' ? tc.result : JSON.stringify(tc.result, null, 2)}</pre>
                                        </div>
                                    )}
                                    {tc.error && (
                                        <div className="tool-call-section">
                                            <div className="tool-call-label">Error</div>
                                            <pre style={{ color: 'var(--destructive)' }}>{tc.error}</pre>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            );
        }

        function ToolCallArgs({ toolCall }) {
            const { toolName, args } = toolCall;

            if (toolName === 'execute_sql' && args && typeof args.sql_query === 'string') {
                const { sql_query, ...otherArgs } = args;
                return (
                    <>
                        <div className="tool-call-section">
                            <div className="tool-call-label">SQL Query</div>
                            <pre>{sql_query}</pre>
                        </div>
                        {Object.keys(otherArgs).length > 0 && (
                            <div className="tool-call-section">
                                <div className="tool-call-label">Other Arguments</div>
                                <pre>{JSON.stringify(otherArgs, null, 2)}</pre>
                            </div>
                        )}
                    </>
                );
            }

            return (
                <div className="tool-call-section">
                    <div className="tool-call-label">Arguments</div>
                    <pre>{JSON.stringify(args, null, 2)}</pre>
                </div>
            );
        }

        ReactDOM.createRoot(document.getElementById('root')).render(<App />);
    </script>
</body>
</html>
"""


class TestResultsHandler(http.server.BaseHTTPRequestHandler):
    """Custom HTTP handler for serving test results."""

    def __init__(self, outputs_dir: Path, *args, **kwargs):
        self.outputs_dir = outputs_dir
        super().__init__(*args, **kwargs)

    def do_GET(self):
        """Handle GET requests."""
        if self.path == "/":
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(get_html_template().encode())
        elif self.path == "/api/files":
            self.send_json_response(self.get_result_files())
        elif self.path.startswith("/api/results/"):
            filename = self.path[len("/api/results/") :]
            self.serve_result_file(filename)
        elif self.path == "/api/trends":
            self.send_json_response(summarize_trends(self.read_result_files()))
        else:
            self.send_error(404, "Not Found")

    def get_result_files(self) -> list[str]:
        """Get list of result JSON files, sorted by most recent first."""
        if not self.outputs_dir.exists():
            return []
        files = sorted(self.outputs_dir.glob("results_*.json"), reverse=True)
        return [f.name for f in files]

    def read_result_files(self) -> list[dict]:
        """Every readable result file; one that is not valid JSON is left out of the trends."""
        result_files = []
        for filename in self.get_result_files():
            try:
                result_files.append(json.loads(read_text(self.outputs_dir / filename)))
            except (OSError, ValueError):
                continue
        return result_files

    def serve_result_file(self, filename: str):
        """Serve a specific result file."""
        # Prevent path traversal
        if ".." in filename or "/" in filename:
            self.send_error(400, "Invalid filename")
            return

        filepath = self.outputs_dir / filename
        if not filepath.exists() or not filepath.is_file():
            self.send_error(404, "File not found")
            return

        try:
            data = json.loads(read_text(filepath))
            self.send_json_response(with_model_summaries(data))
        except Exception as e:
            self.send_error(500, str(e))

    def send_json_response(self, data):
        """Send a JSON response."""
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())

    def log_message(self, format, *args):
        """Suppress default logging."""
        pass


def server(
    port: Annotated[
        int,
        Parameter(
            name=["-p", "--port"],
            help="Port to run the server on.",
        ),
    ] = DEFAULT_PORT,
    no_open: Annotated[
        bool,
        Parameter(
            name=["--no-open"],
            help="Don't automatically open the browser.",
        ),
    ] = False,
    output_dir: Annotated[
        str | None,
        Parameter(
            name=["-o", "--output-dir"],
            help="Folder the results were saved to. Overrides test.output_dir.",
        ),
    ] = None,
):
    """Start a web server to explore test results.

    Opens a browser to view test results in a friendly web interface.

    Examples:
        nao test server
        nao test server --port 9000
        nao test server --no-open
        nao test server --output-dir /tmp/nao-results
    """
    config = NaoConfig.try_load(resolve_project_path(), exit_on_error=True)
    assert config is not None

    outputs_dir = resolve_output_dir(Path.cwd(), output_dir or (config.test.output_dir if config.test else None))

    if not outputs_dir.exists():
        UI.warn(f"No test outputs found at {outputs_dir}")
        UI.info("Run 'nao test' first to generate test results.")
        return

    result_files = list(outputs_dir.glob("results_*.json"))
    if not result_files:
        UI.warn("No result files found.")
        UI.info("Run 'nao test' first to generate test results.")
        return

    UI.info("\n📊 Starting nao test results server...\n")
    UI.print(f"[dim]Project: {config.project_name}[/dim]")
    UI.print(f"[dim]Results folder: {outputs_dir}[/dim]")
    UI.print(f"[dim]Found {len(result_files)} result file(s)[/dim]\n")

    url = f"http://localhost:{port}"

    # Create handler with outputs_dir bound using partial
    handler = partial(TestResultsHandler, outputs_dir)

    try:
        with socketserver.TCPServer(("", port), handler) as httpd:
            UI.success(f"Server running at {url}")
            UI.print("[dim]Press Ctrl+C to stop[/dim]\n")

            if not no_open:
                webbrowser.open(url)

            httpd.serve_forever()
    except KeyboardInterrupt:
        UI.print("\n[dim]Server stopped[/dim]")
    except OSError as e:
        if "Address already in use" in str(e):
            UI.error(f"Port {port} is already in use. Try a different port with --port")
        else:
            raise
