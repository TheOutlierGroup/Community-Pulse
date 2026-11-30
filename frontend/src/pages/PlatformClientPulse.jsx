import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useOutletContext } from 'react-router-dom';
import api from '../services/api.js';
import { normalizeServices } from './platformClientUtils.js';
import { normalizePulseHash, resolvePulseFocusedSection } from './pulseNavigationRules.js';
import ReportDownloads from '../components/platform/ReportDownloads.jsx';
import PulseTrendAnalysisSection from '../components/platform/PulseTrendAnalysisSection.jsx';
import TeamProgressChart from '../components/platform/TeamProgressChart.jsx';
import EventTrendSummary from '../components/platform/EventTrendSummary.jsx';
import { teamsFromDashboard } from '../utils/teamProgress.js';
import {
  buildReportDownloadFilename,
  readDownloadErrorMessage,
} from '../components/platform/reportGeneratorHelpers.js';
import { crmAppBaseUrl } from '../config/appSurface.js';
import { brandStyleVars, brandUsesLightText } from '../utils/eventModeTheme.js';
import {
  EVENT_CHAIN_COPY,
  EVENT_HEADINGS,
  EVENT_LIST_LIMIT,
  EVENT_LOAD_COPY,
  EVENT_QUADRANT_COPY,
  EVENT_QUADRANT_POST_ACTIONS,
  EVENT_QUADRANT_POST_SUBTITLES,
  eventTileQuestions,
  limitGroupedRowsByRisk,
  rankChainRowsByRisk,
} from '../utils/eventModeDashboard.js';
import '../styles/eventMode.css';

const PULSE_DASHBOARD_RETRY_DELAYS_MS = [500, 1200, 2500, 4500];
const QUADRANT_ORDER = ['Motivated but Lost', 'Optimal', 'High Risk', 'Capable but Wary'];
const QUADRANT_DESCRIPTORS_POST = {
  'Optimal': ['Both adoption readiness and sponsorship credibility were strong.', 'The organisation absorbed and sustained the change.'],
  'High Risk': ['Both adoption readiness and sponsorship credibility were weak.', 'Fundamental conditions for successful change were not in place.'],
  'Motivated but Lost': ['People were willing to change but lacked credible leadership support.', 'Sponsorship was the primary risk.'],
  'Capable but Wary': ['Leadership drove the change credibly,', 'but the workforce needed more support to build readiness.'],
};
const QUADRANT_DESCRIPTORS = {
  'Optimal': ['Both adoption readiness and sponsorship credibility are strong.', 'The organisation is positioned to absorb and sustain the change.'],
  'High Risk': ['Both adoption readiness and sponsorship credibility are weak.', 'Fundamental conditions for successful change are not in place.'],
  'Motivated but Lost': ['People are willing to change but lack credible leadership support.', 'Sponsorship is the primary risk.'],
  'Capable but Wary': ['Leadership is driving the change credibly,', 'but the workforce needs more support to build readiness.'],
};
import {
  buildCrossStageDivergenceFlags,
  describeDivergenceEmptyState,
} from '../utils/crossStageDivergence.js';
const DIMENSION_ORDER = ['1A', '1B', '1C', '1D', '2A', '2B', '2C', '2D'];
const PERCEPTION_GAP_THRESHOLD = 1.5;
const INTRA_DIMENSION_DIVERGENCE_THRESHOLD = 1.5;
const DIMENSION_COMPARISON_META = {
  '1A': {
    sharedConstruct: 'Does the team have skills to absorb the change?',
    pairing: 'Strong',
    comparable: true,
    q1Construct: 'Skill support to perform in new ways',
    q2Construct: 'Capacity (time, energy, headspace) to learn',
  },
  '1B': {
    sharedConstruct: 'How has the org handled change historically?',
    pairing: 'Moderate',
    comparable: true,
    q1Construct: 'Past changes stuck without drifting back',
    q2Construct: 'Change delivered in an organised, manageable way',
  },
  '1C': {
    sharedConstruct: 'Different subjects, not directly comparable',
    pairing: 'Excluded',
    comparable: false,
    q1Construct: 'Volume of concurrent changes feels manageable',
    q2Construct: 'Bandwidth to absorb additional change',
  },
  '1D': {
    sharedConstruct: 'Is the layer above supporting the layer below?',
    pairing: 'Strong',
    comparable: true,
    q1Construct: 'Manager actively engages with change, not just passes info',
    q2Construct: 'Concerns raised during change are genuinely heard',
  },
  '2A': {
    sharedConstruct: 'Are senior leaders visibly committed?',
    pairing: 'Moderate',
    comparable: true,
    q1Construct: 'Senior leaders visibly model the change themselves',
    q2Construct: 'Leaders stay present and engaged when change gets hard',
  },
  '2B': {
    sharedConstruct: 'Are leaders modelling the change credibly?',
    pairing: 'Strong',
    comparable: true,
    q1Construct: 'Change applies to leaders as much as to staff',
    q2Construct: "Leaders' words match what actually happens",
  },
  '2C': {
    sharedConstruct: 'Different constructs, not directly comparable',
    pairing: 'Excluded',
    comparable: false,
    q1Construct: 'Honest about challenges, not just selling positives',
    q2Construct: 'Leaders adjust approach when something is not working',
  },
  '2D': {
    sharedConstruct: 'Is the environment safe and sustainable?',
    pairing: 'Strong',
    comparable: true,
    q1Construct: 'Safe to say you are struggling with change',
    q2Construct: 'Genuine support, not performance management',
  },
};

function formatScore(value) {
  if (value == null || Number.isNaN(value)) return '--';
  return value.toFixed(1);
}

function formatPercent(value) {
  if (value == null || Number.isNaN(value)) return '0%';
  return `${Math.round(value)}%`;
}

function formatDelta(value) {
  if (value == null || Number.isNaN(value)) return '--';
  if (value > 0) return `+${value.toFixed(1)}`;
  if (value < 0) return value.toFixed(1);
  return '0.0';
}

function deltaTone(value) {
  if (value == null || Number.isNaN(value) || value === 0) return 'flat';
  return value > 0 ? 'up' : 'down';
}

function formatPulseTimepointLabel(timepoint, duringDate, includeDuringDate = false) {
  if (timepoint === 'pre') return 'Pre';
  if (timepoint === 'completed') return 'Post';
  if (timepoint === 'during') {
    if (!includeDuringDate || !duringDate) return 'During';
    const dt = new Date(`${duringDate}T00:00:00.000Z`);
    if (Number.isNaN(dt.getTime())) return `During - ${duringDate}`;
    return `During - ${dt.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
    })}`;
  }
  return 'During';
}

function formatReportStage(stage) {
  if (stage === 'pre') return 'Pre-Change';
  if (stage === 'mid') return 'Mid-Change';
  if (stage === 'post') return 'Post-Change';
  return stage || '--';
}

function formatReportAuthor(author) {
  if (!author) return 'Unknown';
  const fullName = [author.first_name, author.last_name].filter(Boolean).join(' ').trim();
  return fullName || author.email || 'Unknown';
}

function pause(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function shouldRetryPulseDashboardRequest(err) {
  const status = err?.response?.status;
  if (status == null) return true;
  if (status === 429) return true;
  return status >= 500;
}

function parseRetryDelayMs(err, fallbackMs) {
  const headers = err?.response?.headers || {};
  const retryAfterRaw = headers['retry-after'];
  if (retryAfterRaw != null) {
    const asNumber = Number.parseFloat(String(retryAfterRaw).trim());
    if (Number.isFinite(asNumber) && asNumber >= 0) {
      return Math.round(asNumber * 1000);
    }
    const asDateMs = Date.parse(String(retryAfterRaw));
    if (Number.isFinite(asDateMs)) {
      const delta = Math.max(0, asDateMs - Date.now());
      if (delta > 0) return delta;
    }
  }

  const rateLimitResetRaw = headers['ratelimit-reset'];
  if (rateLimitResetRaw != null) {
    const asNumber = Number.parseFloat(String(rateLimitResetRaw).trim());
    if (Number.isFinite(asNumber) && asNumber >= 0) {
      return Math.round(asNumber * 1000);
    }
  }

  return fallbackMs;
}

function pulseDashboardErrorText(err, attemptCount = 1) {
  const status = err?.response?.status;
  const apiMessage = typeof err?.response?.data?.error === 'string' ? err.response.data.error.trim() : '';
  if (status === 401 || status === 403) {
    return 'Your session has expired. Please sign in again.';
  }
  if (status === 404) {
    return 'Rhythm Engine dashboard is not available for this client yet.';
  }
  if (status === 429) {
    return attemptCount > 1
      ? 'Rhythm Engine dashboard is temporarily rate limited after multiple retries. Please wait a moment and refresh.'
      : 'Rhythm Engine dashboard is temporarily rate limited. Please wait a moment and refresh.';
  }
  if (apiMessage) {
    return attemptCount > 1
      ? `Could not load Rhythm Engine dashboard data after retrying. ${apiMessage}`
      : `Could not load Rhythm Engine dashboard data. ${apiMessage}`;
  }
  return attemptCount > 1
    ? 'Could not load Rhythm Engine dashboard data after retrying. Please try again.'
    : 'Could not load Rhythm Engine dashboard data. Please try again.';
}

async function fetchPulseDashboardWithRetry(orgId, params) {
  let lastError = null;
  const maxAttempts = PULSE_DASHBOARD_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await api.get(`/api/platform/organizations/${orgId}/rhythm-engine-dashboard`, { params });
      return { response, attempts: attempt };
    } catch (err) {
      lastError = err;
      const canRetry = attempt < maxAttempts && shouldRetryPulseDashboardRequest(err);
      if (!canRetry) break;
      const fallbackDelay = PULSE_DASHBOARD_RETRY_DELAYS_MS[attempt - 1] || 5000;
      const delayMs = parseRetryDelayMs(err, fallbackDelay);
      await pause(delayMs);
    }
  }
  const wrappedError = new Error('Rhythm Engine dashboard request failed');
  wrappedError.originalError = lastError;
  wrappedError.retryAttempts = Math.max(1, maxAttempts);
  throw wrappedError;
}

function sectionLabel(sectionId) {
  if (sectionId === 'organisation-scores') return 'Organisation Scores';
  if (sectionId === 'trend-analysis') return 'Trend Analysis';
  if (sectionId === 'sponsorship-analysis') return 'Manager Analysis';
  if (sectionId === 'employee-breakdown') return 'Employee Breakdown';
  if (sectionId === 'team-level-view') return 'Team-Level View';
  if (sectionId === 'reports') return 'Reports';
  return 'Organisation Dashboard';
}

function quadrantTone(name) {
  if (name === 'Optimal') return 'optimal';
  if (name === 'Motivated but Lost') return 'motivated';
  if (name === 'Capable but Wary') return 'wary';
  return 'risk';
}

function quadrantForScores(adoption, sponsorship, threshold = 28) {
  if (!Number.isFinite(adoption) || !Number.isFinite(sponsorship)) return null;
  const adoptionHigh = adoption >= threshold;
  const sponsorshipHigh = sponsorship >= threshold;
  if (adoptionHigh && sponsorshipHigh) return 'Optimal';
  if (adoptionHigh && !sponsorshipHigh) return 'Motivated but Lost';
  if (!adoptionHigh && sponsorshipHigh) return 'Capable but Wary';
  return 'High Risk';
}

function normalizeInviteTimepoint(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'during') return 'mid';
  if (raw === 'completed') return 'post';
  if (raw === 'pre' || raw === 'mid' || raw === 'post') return raw;
  return 'pre';
}

function majorityLabel(values, fallback = '--') {
  const counts = new Map();
  values.forEach((value) => {
    const label = String(value || '').trim();
    if (!label) return;
    counts.set(label, (counts.get(label) || 0) + 1);
  });
  if (counts.size === 0) return fallback;
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

function heatTone(value) {
  if (value == null || Number.isNaN(value)) return 'h1';
  if (value >= 4.0) return 'h5';
  if (value >= 3.5) return 'h4';
  if (value >= 3.0) return 'h3';
  if (value >= 2.5) return 'h2';
  return 'h1';
}

function formatSignedGap(value) {
  if (value == null || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 10) / 10;
  if (rounded === 0) return '0.0';
  return `${rounded > 0 ? '+' : '\u2212'}${Math.abs(rounded).toFixed(1)}`;
}

function scoreTone(value, threshold = 28) {
  if (value == null || !Number.isFinite(value)) return 'neutral';
  if (value >= threshold) return 'positive';
  if (value >= threshold - 5) return 'caution';
  return 'risk';
}

function dimensionQuestionLabel(questionIds = [], fallbackPrefix = 'Q', fallbackIndex = 0) {
  return questionIds[fallbackIndex] || `${fallbackPrefix}${fallbackIndex + 1}`;
}

function renderDimensionGroup(dimension) {
  const suppressSignals = dimension.signalsSuppressed;
  const empIntra = !suppressSignals && dimension.employee.intraGapFlagged;
  const mgrIntra = !suppressSignals && dimension.manager.intraGapFlagged;
  const perceptionFlagged =
    !suppressSignals && dimension.comparable && dimension.perceptionGapFlagged;
  const empAvg = dimension.employee.avg;
  const mgrAvg = dimension.manager.avg;
  const dimAvg = (Number.isFinite(empAvg) && Number.isFinite(mgrAvg))
    ? (empAvg + mgrAvg) / 2
    : (Number.isFinite(empAvg) ? empAvg : (Number.isFinite(mgrAvg) ? mgrAvg : null));
  // Signed as manager minus employee, so "+1.2" means managers rate the
  // question higher than their employees do. Flagging uses the size only.
  const computeQGap = (e, m) => (
    dimension.comparable && Number.isFinite(e) && Number.isFinite(m)
      ? m - e
      : null
  );
  const q1Gap = computeQGap(dimension.employee.q1Avg, dimension.manager.q1Avg);
  const q2Gap = computeQGap(dimension.employee.q2Avg, dimension.manager.q2Avg);
  const q1GapFlagged =
    !suppressSignals && q1Gap != null && Math.abs(q1Gap) >= PERCEPTION_GAP_THRESHOLD;
  const q2GapFlagged =
    !suppressSignals && q2Gap != null && Math.abs(q2Gap) >= PERCEPTION_GAP_THRESHOLD;
  const empQ1Label = dimensionQuestionLabel(dimension.employeeQuestionIds, 'Q', 0);
  const empQ2Label = dimensionQuestionLabel(dimension.employeeQuestionIds, 'Q', 1);
  const mgrQ1Label = dimensionQuestionLabel(dimension.managerQuestionIds, 'MQ', 0);
  const mgrQ2Label = dimensionQuestionLabel(dimension.managerQuestionIds, 'MQ', 1);
  const heatClass = (value, extra) => [
    'pulse-clean-dimensions__heat',
    `pulse-clean-dimensions__heat--${heatTone(value)}`,
    extra,
  ].filter(Boolean).join(' ');
  const constructLabel = `${dimension.employeeLabel} <-> ${dimension.managerLabel}`;
  const q1Construct = dimension.q1Construct
    || `${empQ1Label} / ${mgrQ1Label}`;
  const q2Construct = dimension.q2Construct
    || `${empQ2Label} / ${mgrQ2Label}`;
  return (
    <Fragment key={dimension.id}>
      <tr className="pulse-clean-dimensions__dim-header">
        <td className="pulse-clean-dimensions__id">{dimension.id}</td>
        <td colSpan={5} className="pulse-clean-dimensions__dim-header-cell">
          <div className="pulse-clean-dimensions__construct-row">
            <div className="pulse-clean-dimensions__construct-heading">
              <p className="pulse-clean-dimensions__construct-label">{constructLabel}</p>
              {dimension.sharedConstruct ? (
                <p className="pulse-clean-dimensions__construct-subtitle">{dimension.sharedConstruct}</p>
              ) : null}
            </div>
            <div className="pulse-clean-dimensions__construct-flags">
              <span className={`pulse-clean-dimensions__pair pulse-clean-dimensions__pair--${dimension.comparable ? 'comparable' : 'non'}`}>
                {dimension.comparable ? 'Comparable pair' : 'Non-comparable pair'}
              </span>
              {empIntra ? (
                <span className="pulse-clean-dimensions__flag pulse-clean-dimensions__flag--ai">AI · Intra (emp)</span>
              ) : null}
              {mgrIntra ? (
                <span className="pulse-clean-dimensions__flag pulse-clean-dimensions__flag--ai">AI · Intra (mgr)</span>
              ) : null}
              {perceptionFlagged ? (
                <span className="pulse-clean-dimensions__flag pulse-clean-dimensions__flag--ai">AI · Perception gap</span>
              ) : null}
            </div>
          </div>
        </td>
      </tr>
      <tr className="pulse-clean-dimensions__q-row">
        <td className="pulse-clean-dimensions__q-id">
          <span className="pulse-clean-dimensions__q-id-text">{empQ1Label}/{mgrQ1Label}</span>
        </td>
        <td className="pulse-clean-dimensions__construct-cell">
          <div className="pulse-clean-dimensions__construct-cell-row">
            <p className="pulse-clean-dimensions__construct-cell-label">{q1Construct}</p>
            {q1GapFlagged ? (
              <span className="pulse-clean-dimensions__flag pulse-clean-dimensions__flag--ai">AI · Q1 gap</span>
            ) : null}
          </div>
        </td>
        <td>
          <span className={heatClass(dimension.employee.q1Avg, empIntra ? 'pulse-clean-dimensions__heat--diverged' : '')}>
            {formatScore(dimension.employee.q1Avg)}
          </span>
        </td>
        <td>
          <span className={heatClass(dimension.manager.q1Avg, mgrIntra ? 'pulse-clean-dimensions__heat--diverged' : '')}>
            {formatScore(dimension.manager.q1Avg)}
          </span>
        </td>
        <td className={q1GapFlagged ? 'pulse-clean-dimensions__gap pulse-clean-dimensions__gap--flagged' : 'pulse-clean-dimensions__gap'}>
          {formatSignedGap(q1Gap)}
        </td>
        <td rowSpan={2} className="pulse-clean-dimensions__dim-avg-cell">
          <span className={heatClass(dimAvg, ['pulse-clean-dimensions__heat--dim', perceptionFlagged ? 'pulse-clean-dimensions__heat--flagged' : ''].filter(Boolean).join(' '))}>
            {formatScore(dimAvg)}
          </span>
        </td>
      </tr>
      <tr className="pulse-clean-dimensions__q-row pulse-clean-dimensions__q-row--last">
        <td className="pulse-clean-dimensions__q-id">
          <span className="pulse-clean-dimensions__q-id-text">{empQ2Label}/{mgrQ2Label}</span>
        </td>
        <td className="pulse-clean-dimensions__construct-cell">
          <div className="pulse-clean-dimensions__construct-cell-row">
            <p className="pulse-clean-dimensions__construct-cell-label">{q2Construct}</p>
            {q2GapFlagged ? (
              <span className="pulse-clean-dimensions__flag pulse-clean-dimensions__flag--ai">AI · Q2 gap</span>
            ) : null}
          </div>
        </td>
        <td>
          <span className={heatClass(dimension.employee.q2Avg, empIntra ? 'pulse-clean-dimensions__heat--diverged' : '')}>
            {formatScore(dimension.employee.q2Avg)}
          </span>
        </td>
        <td>
          <span className={heatClass(dimension.manager.q2Avg, mgrIntra ? 'pulse-clean-dimensions__heat--diverged' : '')}>
            {formatScore(dimension.manager.q2Avg)}
          </span>
        </td>
        <td className={q2GapFlagged ? 'pulse-clean-dimensions__gap pulse-clean-dimensions__gap--flagged' : 'pulse-clean-dimensions__gap'}>
          {formatSignedGap(q2Gap)}
        </td>
      </tr>
    </Fragment>
  );
}

function normalizeThresholdStatus(status) {
  const normalized = String(status || '').trim().toLowerCase();
  if (normalized.includes('above')) return 'above';
  return 'below';
}

function thresholdSignalColor(status) {
  return normalizeThresholdStatus(status) === 'above' ? 'var(--pulse-green)' : 'var(--pulse-red)';
}

function loadBandClassName(label) {
  return String(label || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

function loadBandDescription(band) {
  if (band === 'Sustainable') return 'Genuine surplus capacity. Ready to lead change actively.';
  if (band === 'Stretched') return 'Managing, but at risk under significant additional load.';
  if (band === 'At Capacity') return 'Requires structured support and executive air cover.';
  if (band === 'Overloaded') return 'Risk amplifier. Do not launch without addressing load first.';
  return '';
}

function loadBandColor(band) {
  if (band === 'Sustainable') return 'var(--pulse-green)';
  if (band === 'Stretched') return 'var(--pulse-amber)';
  if (band === 'At Capacity') return 'var(--pulse-orange)';
  if (band === 'Overloaded') return 'var(--pulse-red)';
  return 'var(--pulse-text)';
}

function loadBandTextClassName(band) {
  const normalized = loadBandClassName(band);
  if (normalized === 'sustainable') return 'pulse-sa-load-text--sustainable';
  if (normalized === 'stretched') return 'pulse-sa-load-text--stretched';
  if (normalized === 'at-capacity') return 'pulse-sa-load-text--at-capacity';
  if (normalized === 'overloaded') return 'pulse-sa-load-text--overloaded';
  return '';
}

function renderSignalMarkup(text) {
  const source = String(text || '').trim();
  if (!source) return null;
  const nodes = [];
  const regex = /<strong>(.*?)<\/strong>/gi;
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(source)) != null) {
    if (match.index > lastIndex) {
      nodes.push(source.slice(lastIndex, match.index));
    }
    nodes.push(<strong key={`signal-strong-${match.index}`}>{match[1]}</strong>);
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < source.length) nodes.push(source.slice(lastIndex));
  return nodes.length > 0 ? nodes : source;
}

function sponsorshipSignalVariantClass(variant) {
  const normalized = String(variant || '').trim().toLowerCase();
  if (normalized === 'red') return 'pulse-sa-signal--red';
  if (normalized === 'orange') return 'pulse-sa-signal--orange';
  return 'pulse-sa-signal--amber';
}

function sponsorshipChainVerdictState(verdict, interventionRequired) {
  const fromBackend = String(verdict?.state || '').trim().toLowerCase();
  if (
    fromBackend === 'functioning'
    || fromBackend === 'monitoring'
    || fromBackend === 'failed'
    || fromBackend === 'resilient-under-supported'
    || fromBackend === 'at-risk-leadership'
  ) {
    return fromBackend;
  }

  const headline = String(verdict?.headline || '').trim().toLowerCase();
  if (headline.includes('resilient') && headline.includes('under-supported')) return 'resilient-under-supported';
  if (headline.includes('supported') && headline.includes('not resilient')) return 'at-risk-leadership';
  if (headline.includes('not functioning') || headline.includes('failed')) return 'failed';
  if (headline.includes('monitor')) return 'monitoring';
  if (headline.includes('functioning')) return 'functioning';

  return interventionRequired ? 'failed' : 'functioning';
}

function sponsorshipChainVerdictPresentation(state) {
  if (state === 'failed') {
    return {
      statement: 'The sponsorship chain is not functioning.',
      subLabel: 'Managers are absorbing pressure from both directions and need immediate intervention to restore sponsorship flow.',
      className: 'pulse-sa-chain-verdict__statement--failed',
    };
  }

  if (state === 'resilient-under-supported') {
    return {
      statement: 'Managers are resilient, but under-supported.',
      subLabel: "Your management layer has what it takes to sponsor their own teams — but they're doing it without adequate backing from senior leadership. That's not sustainable without support from above.",
      className: 'pulse-sa-chain-verdict__statement--resilient-under-supported',
    };
  }

  if (state === 'at-risk-leadership') {
    return {
      statement: 'Managers are supported, but not resilient enough.',
      subLabel: "Your management layer is receiving credible backing from senior leadership — but they don't yet have the capacity to carry that support down to their teams. That's not sustainable without more resilience at the manager level.",
      className: 'pulse-sa-chain-verdict__statement--at-risk-leadership',
    };
  }

  if (state === 'monitoring') {
    return {
      statement: 'The sponsorship chain is being monitored.',
      subLabel: 'Core sponsorship conditions are holding, but active monitoring is required to prevent slippage in manager readiness.',
      className: 'pulse-sa-chain-verdict__statement--monitoring',
    };
  }

  return {
    statement: 'The sponsorship chain is functioning.',
    subLabel: 'Leaders are receiving support and have capacity to sponsor change through their teams.',
    className: 'pulse-sa-chain-verdict__statement--functioning',
  };
}

const chainMatrixQuadOrder = [
  {
    status: 'At-Risk Leadership',
    backendName: 'Breaking at Manager Level',
    label: 'Breaking at manager level',
    className: 'cp-bm',
    color: 'var(--pulse-amber)',
    description: 'Senior sponsorship is present. The chain is failing at the manager layer — equip and support before rollout.',
  },
  {
    status: 'Chain Functioning',
    backendName: 'Chain Functioning',
    label: 'Chain functioning',
    className: 'cp-fn',
    color: 'var(--pulse-green)',
    description: 'Both layers adequate. Proceed with standard support structures.',
  },
  {
    status: 'Failed at Both Levels',
    backendName: 'Sponsorship Failed at Both Levels',
    label: 'Failed at both levels',
    className: 'cp-fb',
    color: 'var(--pulse-red)',
    description: 'Critical. Neither senior sponsorship nor manager capacity is adequate. Structural redesign required.',
  },
  {
    status: 'Resilient, Under-supported',
    backendName: 'Managers Resilient, Under-Supported',
    label: 'Managers resilient, under-supported',
    className: 'cp-ru',
    color: 'var(--pulse-orange)',
    description: 'Managers are holding the line without adequate senior backing. This will not sustain under significant load.',
  },
];

function chainStatePillClass(state) {
  const s = String(state || '').trim();
  if (s === 'Chain Functioning') return 'cp-fn';
  if (s === 'Breaking at Manager Level' || s === 'At-Risk Leadership') return 'cp-bm';
  if (s === 'Managers Resilient, Under-Supported' || s === 'Resilient, Under-supported') return 'cp-ru';
  if (s === 'Sponsorship Failed at Both Levels' || s === 'Failed at Both Levels') return 'cp-fb';
  return '';
}

const TREND_PRE_KEY = 'pre';
const TREND_POST_KEY = 'post';

function trendDuringKey(sessionId) {
  return `during:${sessionId}`;
}

function formatTrendCheckpointDate(dateKey) {
  const raw = String(dateKey || '').trim();
  if (!raw) return 'Unknown date';
  const dt = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(dt.getTime())) return raw;
  return dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function average(values) {
  const filtered = values.filter((value) => Number.isFinite(value));
  if (filtered.length === 0) return null;
  return filtered.reduce((sum, value) => sum + value, 0) / filtered.length;
}

function buildTrendStageSnapshot(stageKey, label, payload) {
  const dimensions = Array.isArray(payload?.dimensions) ? payload.dimensions : [];
  const byId = new Map(dimensions.map((row) => [row.id, row]));
  const employeeDimensions = Object.fromEntries(
    DIMENSION_ORDER.map((id) => [id, Number.isFinite(byId.get(id)?.energyAvg) ? byId.get(id).energyAvg : null])
  );
  const managerDimensions = Object.fromEntries(
    DIMENSION_ORDER.map((id) => [id, Number.isFinite(byId.get(id)?.frictionAvg) ? byId.get(id).frictionAvg : null])
  );
  // RED-064: a withheld manager cohort is not a cohort of zeros; Trend
  // Analysis gets no manager figures for that stage rather than 0%.
  const managerCohortWithheld = payload?.sponsorshipAnalysis?.cohort?.sampleSizeMet === false;
  const loadBands = !managerCohortWithheld && Array.isArray(payload?.sponsorshipAnalysis?.section2?.bands)
    ? payload.sponsorshipAnalysis.section2.bands
    : [];
  const chainStates = !managerCohortWithheld && Array.isArray(payload?.sponsorshipAnalysis?.section3?.states)
    ? payload.sponsorshipAnalysis.section3.states
    : [];
  // RED-065: the stage's quadrant is the organisation-level classification
  // from its average scores, not the most common individual quadrant.
  const dominantQuadrant = String(payload?.kpis?.orgQuadrant || '').trim()
    || [...(payload?.quadrants || [])]
      .sort((a, b) => (Number(b?.percent) || 0) - (Number(a?.percent) || 0))[0]?.name || '--';
  const employeeSponsorshipAvg = average([
    employeeDimensions['2A'],
    employeeDimensions['2B'],
    employeeDimensions['2C'],
    employeeDimensions['2D'],
  ]);
  const managerSponsorshipAvg = average([
    managerDimensions['2A'],
    managerDimensions['2B'],
    managerDimensions['2C'],
    managerDimensions['2D'],
  ]);

  return {
    key: stageKey,
    label,
    available: Boolean(payload),
    // Per-team scores at this checkpoint (withheld teams already removed).
    teams: teamsFromDashboard(payload),
    // Per business level (Division, Team...) for the Event mode summary.
    groupLevels: Array.isArray(payload?.groupBreakdown) ? payload.groupBreakdown : [],
    adoptionScore: Number.isFinite(payload?.kpis?.adoptionScore) ? payload.kpis.adoptionScore : null,
    sponsorshipScore: Number.isFinite(payload?.kpis?.sponsorshipScore) ? payload.kpis.sponsorshipScore : null,
    quadrant: dominantQuadrant,
    receivedAvg: Number.isFinite(payload?.sponsorshipAnalysis?.section1?.received?.avg)
      ? payload.sponsorshipAnalysis.section1.received.avg
      : null,
    capacityAvg: Number.isFinite(payload?.sponsorshipAnalysis?.section1?.capacity?.avg)
      ? payload.sponsorshipAnalysis.section1.capacity.avg
      : null,
    loadBands: managerCohortWithheld ? {} : {
      Sustainable: Number(loadBands.find((band) => band.name === 'Sustainable')?.percent || 0),
      Stretched: Number(loadBands.find((band) => band.name === 'Stretched')?.percent || 0),
      'At Capacity': Number(loadBands.find((band) => band.name === 'At Capacity')?.percent || 0),
      Overloaded: Number(loadBands.find((band) => band.name === 'Overloaded')?.percent || 0),
    },
    chainStates: managerCohortWithheld ? {} : {
      'Chain Functioning': Number(chainStates.find((row) => row.name === 'Chain Functioning')?.percent || 0),
      'Breaking at Manager Level': Number(chainStates.find((row) => row.name === 'Breaking at Manager Level')?.percent || 0),
      'Managers Resilient, Under-Supported': Number(chainStates.find((row) => row.name === 'Managers Resilient, Under-Supported')?.percent || 0),
      'Sponsorship Failed at Both Levels': Number(chainStates.find((row) => row.name === 'Sponsorship Failed at Both Levels')?.percent || 0),
    },
    dimensions: {
      employee: employeeDimensions,
      manager: managerDimensions,
    },
    employeeSponsorshipAvg,
    managerSponsorshipAvg,
    managerCohortWithheld,
    responseCount: Number.isFinite(payload?.kpis?.completedTotal) ? payload.kpis.completedTotal : 0,
    perceptionGap: employeeSponsorshipAvg != null && managerSponsorshipAvg != null
      ? managerSponsorshipAvg - employeeSponsorshipAvg
      : null,
  };
}

export default function PlatformClientPulse() {
  const {
    org,
    orgId,
    clientLogoUrl,
    pulseSelectedManagerIds: selectedManagerIds,
    setPulseSelectedManagerIds,
    pulseIncludeManagerSelf: includeManagerSelf,
    setPulseManagerOptions,
    pulseTimepoint,
    pulseDuringDate,
    pulseDuringSessionId,
    pulseTimepointOptions,
    pulsePostTriggered,
    trendAnalysisVisible,
  } = useOutletContext();
  const location = useLocation();

  const [dashboard, setDashboard] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  // Event mode (temporary per-client presentation layer): compact, branded
  // dashboard with plain-English labels and capped lists.
  const [eventModeInfo, setEventModeInfo] = useState(null);
  const [eventShowAllTeams, setEventShowAllTeams] = useState(false);
  const [eventShowAllChainTeams, setEventShowAllChainTeams] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setEventModeInfo(null);
    if (!orgId) return undefined;
    api
      .get(`/api/platform/organizations/${orgId}/event-mode`)
      .then(({ data }) => {
        if (!cancelled) setEventModeInfo(data?.eventMode || null);
      })
      .catch(() => {
        if (!cancelled) setEventModeInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);
  const eventActive = Boolean(eventModeInfo?.active);
  const eventTheme = eventActive ? eventModeInfo.theme : null;
  // Event mode: the client's colours apply to the whole screen while the
  // dashboard is open (sidebar highlight included), then are removed.
  useEffect(() => {
    if (!eventActive) return undefined;
    const vars = brandStyleVars(eventTheme);
    const root = document.documentElement;
    Object.entries(vars).forEach(([name, value]) => root.style.setProperty(name, value));
    document.body.classList.add('event-themed');
    return () => {
      Object.keys(vars).forEach((name) => root.style.removeProperty(name));
      document.body.classList.remove('event-themed');
    };
  }, [eventActive, eventTheme]);
  const [groupInviteMap, setGroupInviteMap] = useState({});
  const [reports, setReports] = useState([]);
  const [reportsLoading, setReportsLoading] = useState(true);
  const [reportsError, setReportsError] = useState('');
  const [trendSnapshots, setTrendSnapshots] = useState({});
  const [trendSignals, setTrendSignals] = useState({});
  const [trendLoading, setTrendLoading] = useState(true);
  const [trendError, setTrendError] = useState('');
  // null = not yet defaulted. Once set, holds the During checkpoint ids the
  // admin wants plotted alongside Pre/Post — lets a long engagement with
  // several During checkpoints show more than the old fixed 3 time points.
  const [selectedTrendDuringIds, setSelectedTrendDuringIds] = useState(null);
  const loadRequestIdRef = useRef(0);

  const enabledServices = normalizeServices(org.settings);
  const pulseEnabled = enabledServices.includes('pulse');
  const pulseFocusedSection = useMemo(
    () => resolvePulseFocusedSection(location.hash, trendAnalysisVisible),
    [location.hash, trendAnalysisVisible]
  );
  const normalizedPulseHash = useMemo(() => normalizePulseHash(location.hash), [location.hash]);
  const pageTitle = sectionLabel(pulseFocusedSection);
  const showingFullDashboard = !normalizedPulseHash || normalizedPulseHash === 'organisation-dashboard';
  const showingSponsorshipOnly = !showingFullDashboard
    && pulseFocusedSection === 'sponsorship-analysis'
    && (normalizedPulseHash === 'sponsorship-analysis' || normalizedPulseHash === 'manager-load-report');
  const showTopSummaryCard = showingFullDashboard || showingSponsorshipOnly;
  const showTopSummaryScoreKpis = showingSponsorshipOnly;
  const showTopSummarySponsorshipSignals = showingSponsorshipOnly;
  const managerFocusedTopCard = showingSponsorshipOnly;
  const showReadinessSection = pulseFocusedSection === 'organisation-scores';
  const showScoresSection = pulseFocusedSection === 'sponsorship-analysis';
  const showTrendSection = pulseFocusedSection === 'trend-analysis';
  // Event mode: Trend shows every checkpoint at once, so the sidebar's
  // single "Point in time" picker would only confuse an audience there.
  useEffect(() => {
    if (!(eventActive && showTrendSection)) return undefined;
    document.body.classList.add('event-hide-timepoint');
    return () => document.body.classList.remove('event-hide-timepoint');
  }, [eventActive, showTrendSection]);
  const showTeamLevelSection = pulseFocusedSection === 'team-level-view';
  const showReportsSection = pulseFocusedSection === 'reports';
  // Stages not started yet (no During checkpoint, Post not opened) are left
  // out of the available reports list entirely.
  const reportLockedStages = useMemo(
    () => [
      ...((Array.isArray(pulseTimepointOptions) ? pulseTimepointOptions : []).some((row) => row?.phase === 'during')
        ? []
        : ['mid']),
      ...(pulsePostTriggered ? [] : ['post']),
    ],
    [pulseTimepointOptions, pulsePostTriggered]
  );
  const kpis = dashboard?.kpis || {};
  const scoreSemantics = dashboard?.scoreSemantics || {};
  // False when the current scope (org-wide, or narrowed by the manager
  // filter) has too few respondents to return real scores — see
  // DASHBOARD_MIN_SAMPLE_SIZE on the backend. Defaults true so dashboards
  // from before this field existed don't spuriously show "insufficient
  // data".
  const orgSampleSizeMet = dashboard?.orgSampleSizeMet !== false;
  const minSampleSize = Number.isFinite(dashboard?.minSampleSize) ? dashboard.minSampleSize : 5;
  const quadrants = useMemo(() => {
    const source = dashboard?.quadrants || [];
    return QUADRANT_ORDER.map((name) => source.find((q) => q.name === name) || { name, percent: 0 });
  }, [dashboard?.quadrants]);
  const dominantQuadrant = useMemo(
    () => [...quadrants].sort((a, b) => (Number(b?.percent) || 0) - (Number(a?.percent) || 0))[0] || { name: '--', percent: 0 },
    [quadrants]
  );
  // RED-065: the headline names the organisation's own classification
  // (from its average scores, as the verdict, Trend Analysis and the report
  // do), with the share of respondents in that quadrant. It used to name
  // whichever quadrant held the most individuals, so a High Risk, Not
  // Cleared organisation could headline "Optimal". Falls back to the old
  // behaviour only for a payload without orgQuadrant.
  const headlineQuadrant = useMemo(() => {
    const orgQuadrantName = String(kpis?.orgQuadrant || '').trim();
    if (orgQuadrantName) {
      const match = quadrants.find((q) => q.name === orgQuadrantName);
      return { name: orgQuadrantName, percent: match?.percent ?? 0, fromOrgAverage: true };
    }
    return { ...dominantQuadrant, fromOrgAverage: false };
  }, [kpis?.orgQuadrant, quadrants, dominantQuadrant]);
  const optimalPercent = quadrants.find((q) => q.name === 'Optimal')?.percent ?? 0;
  const insightCards = (dashboard?.alerts || []).slice(0, 3);
  const sponsorshipSignals = dashboard?.sponsorshipAnalysis?.signals || null;
  const threshold = Number.isFinite(scoreSemantics.threshold) ? scoreSemantics.threshold : 28;
  const adoptionScore = Number.isFinite(kpis.adoptionScore) ? kpis.adoptionScore : null;
  const sponsorshipScore = Number.isFinite(kpis.sponsorshipScore) ? kpis.sponsorshipScore : null;
  const managerBreakdownRows = dashboard?.byManager || [];
  const dimensions = dashboard?.dimensions || [];
  const dimensionHeatmapRows = useMemo(() => {
    const byId = new Map(dimensions.map((row) => [row.id, row]));
    return DIMENSION_ORDER.map((id) => {
      const base = byId.get(id) || {};
      const meta = DIMENSION_COMPARISON_META[id] || {
        sharedConstruct: '',
        pairing: 'Excluded',
        comparable: false,
        q1Construct: '',
        q2Construct: '',
      };
      const comparable = typeof base.comparable === 'boolean' ? base.comparable : meta.comparable;
      const employeeQuestionIds = Array.isArray(base?.employee?.questionIds)
        ? base.employee.questionIds
        : [];
      const managerQuestionIds = Array.isArray(base?.manager?.questionIds)
        ? base.manager.questionIds
        : [];
      const employeeAvg = Number.isFinite(base?.employee?.average)
        ? base.employee.average
        : (Number.isFinite(base.energyAvg) ? base.energyAvg : null);
      const managerAvg = Number.isFinite(base?.manager?.average)
        ? base.manager.average
        : (Number.isFinite(base.frictionAvg) ? base.frictionAvg : null);
      const employeeQ1Avg = Number.isFinite(base?.employee?.q1Avg) ? base.employee.q1Avg : null;
      const employeeQ2Avg = Number.isFinite(base?.employee?.q2Avg) ? base.employee.q2Avg : null;
      const managerQ1Avg = Number.isFinite(base?.manager?.q1Avg) ? base.manager.q1Avg : null;
      const managerQ2Avg = Number.isFinite(base?.manager?.q2Avg) ? base.manager.q2Avg : null;
      const employeeIntraGap = Number.isFinite(base?.employee?.intraGap)
        ? base.employee.intraGap
        : (Number.isFinite(employeeQ1Avg) && Number.isFinite(employeeQ2Avg)
          ? Math.abs(employeeQ1Avg - employeeQ2Avg)
          : null);
      const managerIntraGap = Number.isFinite(base?.manager?.intraGap)
        ? base.manager.intraGap
        : (Number.isFinite(managerQ1Avg) && Number.isFinite(managerQ2Avg)
          ? Math.abs(managerQ1Avg - managerQ2Avg)
          : null);
      const gap = Number.isFinite(base.perceptionGap)
        ? base.perceptionGap
        : (comparable && employeeAvg != null && managerAvg != null
          ? Math.abs(employeeAvg - managerAvg)
          : null);
      const employeeCount = Number.isFinite(base?.employee?.count) ? base.employee.count : 0;
      const managerCount = Number.isFinite(base?.manager?.count) ? base.manager.count : 0;
      const signalsSuppressed =
        employeeCount < minSampleSize
        || managerCount < minSampleSize;
      return {
        id,
        employeeLabel: base.label || '--',
        managerLabel: base.managerLabel || '--',
        comparable,
        pairing: meta.pairing,
        sharedConstruct: meta.sharedConstruct,
        q1Construct: meta.q1Construct || '',
        q2Construct: meta.q2Construct || '',
        employeeQuestionIds,
        managerQuestionIds,
        signalsSuppressed,
        employee: {
          q1Avg: employeeQ1Avg,
          q2Avg: employeeQ2Avg,
          avg: employeeAvg,
          count: employeeCount,
          intraGap: employeeIntraGap,
          intraGapFlagged:
            typeof base?.employee?.intraGapFlagged === 'boolean'
              ? base.employee.intraGapFlagged
              : (employeeIntraGap != null && employeeIntraGap >= INTRA_DIMENSION_DIVERGENCE_THRESHOLD),
        },
        manager: {
          q1Avg: managerQ1Avg,
          q2Avg: managerQ2Avg,
          avg: managerAvg,
          count: managerCount,
          intraGap: managerIntraGap,
          intraGapFlagged:
            typeof base?.manager?.intraGapFlagged === 'boolean'
              ? base.manager.intraGapFlagged
              : (managerIntraGap != null && managerIntraGap >= INTRA_DIMENSION_DIVERGENCE_THRESHOLD),
        },
        gap,
        perceptionGapFlagged:
          typeof base?.perceptionGapFlagged === 'boolean'
            ? base.perceptionGapFlagged
            : (gap != null && gap >= PERCEPTION_GAP_THRESHOLD),
      };
    });
  }, [dimensions, minSampleSize]);
  const dimensionHeatmapColumns = useMemo(() => {
    const midpoint = Math.ceil(dimensionHeatmapRows.length / 2);
    return [dimensionHeatmapRows.slice(0, midpoint), dimensionHeatmapRows.slice(midpoint)];
  }, [dimensionHeatmapRows]);
  // D-08: this used to derive counts from managerBreakdownRows -- the
  // per-team breakdown, which nulls out a manager's loadBand when their
  // OWN team falls below the 5-respondent anonymity floor. Those
  // suppressed managers still counted toward the total, just toward no
  // band, so the four percentages stopped summing to 100%. Section 2 is a
  // cohort-wide aggregate across every manager respondent, not a
  // team-level breakdown, so the floor shouldn't touch it at all -- the
  // backend already computes this correctly (unsuppressed, same source as
  // the section's own insight text) and sends it as section2.bands.
  const managerLoadDistribution = useMemo(() => {
    const bands = ['Sustainable', 'Stretched', 'At Capacity', 'Overloaded'];
    const backendBands = Array.isArray(dashboard?.sponsorshipAnalysis?.section2?.bands)
      ? dashboard.sponsorshipAnalysis.section2.bands
      : [];
    return bands.map((band) => {
      const row = backendBands.find((b) => b.name === band);
      return { band, count: Number(row?.count || 0), percent: Number(row?.percent || 0) };
    });
  }, [dashboard?.sponsorshipAnalysis?.section2?.bands]);
  const criticalLoadPercent = managerLoadDistribution
    .filter((item) => item.band === 'At Capacity' || item.band === 'Overloaded')
    .reduce((sum, item) => sum + item.percent, 0);
  const overloadedPercent = managerLoadDistribution.find((item) => item.band === 'Overloaded')?.percent || 0;
  const sponsorshipGap = adoptionScore == null || sponsorshipScore == null
    ? null
    : (adoptionScore - sponsorshipScore);
  const interventionRequired = (sponsorshipScore != null && sponsorshipScore < threshold)
    || overloadedPercent > 10
    || optimalPercent < 25;
  const chainVerdictState = sponsorshipChainVerdictState(
    dashboard?.sponsorshipAnalysis?.verdict,
    interventionRequired
  );
  const chainVerdictPresentation = sponsorshipChainVerdictPresentation(chainVerdictState);
  const sponsorshipExecutiveSignal = interventionRequired
    ? 'Managers are absorbing pressure from both directions and need targeted sponsorship support.'
    : 'Sponsorship coverage is broadly holding; continue monitoring manager load pressure.';
  // D-08: same issue as managerLoadDistribution above -- this used to
  // count from managerBreakdownRows filtered to sampleSizeMet rows, so
  // both the numerator AND denominator excluded managers suppressed at
  // the team level, which is a different sample-size check (their own
  // team's direct-report count) from anything about the manager cohort
  // itself. Section 3 is the same cohort-wide aggregate as Section 2, so
  // it reads from the backend's unsuppressed section3.states instead,
  // matched onto chainMatrixQuadOrder's backendName.
  const chainStatusDistribution = useMemo(() => {
    const backendStates = Array.isArray(dashboard?.sponsorshipAnalysis?.section3?.states)
      ? dashboard.sponsorshipAnalysis.section3.states
      : [];
    return chainMatrixQuadOrder.map((quad) => {
      const row = backendStates.find((s) => s.name === quad.backendName);
      return { status: quad.status, count: Number(row?.count || 0), percent: Number(row?.percent || 0) };
    });
  }, [dashboard?.sponsorshipAnalysis?.section3?.states]);
  const groupLevelLabels = useMemo(() => {
    const labels = Array.isArray(org?.settings?.groupLevelLabels) ? org.settings.groupLevelLabels : [];
    return labels.map((value) => String(value || '').trim()).filter(Boolean);
  }, [org?.settings?.groupLevelLabels]);
  const groupedTeamRows = useMemo(() => {
    if (!managerBreakdownRows.length) return [];

    const createNode = (name, depth = 0, key = 'root', parentKey = null) => ({
      key,
      parentKey,
      name,
      depth,
      children: new Map(),
      managers: [],
      aggregate: null,
    });
    const root = createNode('root', -1);

    managerBreakdownRows.forEach((managerRow) => {
      const managerGroups = Array.isArray(groupInviteMap?.[managerRow.managerId])
        ? groupInviteMap[managerRow.managerId]
        : [];
      const path = managerGroups
        .map((value) => String(value || '').trim())
        .filter(Boolean);
      const normalizedPath = path.length > 0 ? path : ['Unassigned'];

      let cursor = root;
      normalizedPath.forEach((segment, index) => {
        if (!cursor.children.has(segment)) {
          const parentKey = cursor.depth >= 0 ? cursor.key : null;
          const childKey = `${cursor.key}:${segment}`;
          cursor.children.set(segment, createNode(segment, index, childKey, parentKey));
        }
        cursor = cursor.children.get(segment);
      });
      cursor.managers.push(managerRow);
    });

    const aggregateNode = (node) => {
      const childAggregates = [...node.children.values()].map(aggregateNode);
      const ownManagers = node.managers;
      const allManagers = [...ownManagers, ...childAggregates.flatMap((item) => item.allManagers)];
      const weightedRows = allManagers.map((row) => {
        const weight = Math.max(1, Number(row.directReportCompletedCount || row.completedResponses || 0));
        return { row, weight };
      });
      const weightedAverage = (selector) => {
        // Weight the denominator by only the rows that actually contribute
        // a value — a manager suppressed for insufficient team sample size
        // has a null score but a real (nonzero) weight, and including that
        // weight in the denominator while its value contributes 0 to the
        // numerator would silently dilute the group average toward zero.
        const contributing = weightedRows.filter((item) => {
          const value = selector(item.row);
          return value != null && !Number.isNaN(value);
        });
        const totalWeight = contributing.reduce((sum, item) => sum + item.weight, 0);
        if (!contributing.length || totalWeight <= 0) return null;
        const numerator = contributing.reduce((sum, item) => {
          const value = selector(item.row);
          return sum + (value * item.weight);
        }, 0);
        return numerator / totalWeight;
      };

      const trend = [0, 1, 2, 3].map((index) => {
        const values = weightedRows
          .map((item) => {
            const score = item.row?.trend?.[index]?.adoptionScore;
            if (score == null || Number.isNaN(score)) return null;
            return { score, weight: item.weight };
          })
          .filter(Boolean);
        if (!values.length) return null;
        const sumWeight = values.reduce((sum, value) => sum + value.weight, 0);
        if (sumWeight <= 0) return null;
        return values.reduce((sum, value) => sum + (value.score * value.weight), 0) / sumWeight;
      });

      const aggregateAdoption = weightedAverage((row) => row.adoptionScore);
      const aggregateSponsorship = weightedAverage((row) => row.sponsorshipScore);

      node.aggregate = {
        allManagers,
        responses: allManagers.reduce((sum, row) => sum + (row.directReportCompletedCount || 0), 0),
        adoption: aggregateAdoption,
        sponsorship: aggregateSponsorship,
        loadBand: majorityLabel(allManagers.map((row) => row.managerLoadBand), '--'),
        quadrant: quadrantForScores(aggregateAdoption, aggregateSponsorship, threshold) || '--',
        trend,
      };
      return node.aggregate;
    };

    aggregateNode(root);

    const flattened = [];
    const walk = (node) => {
      const children = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name));
      children.forEach((child) => {
        flattened.push({
          key: child.key,
          parentKey: child.parentKey,
          depth: child.depth,
          name: child.name,
          hasChildren: child.children.size > 0,
          ...child.aggregate,
        });
        walk(child);
      });
    };
    walk(root);
    return flattened;
  }, [groupInviteMap, managerBreakdownRows]);
  const [expandedGroupKeys, setExpandedGroupKeys] = useState({});
  const visibleGroupedTeamRows = useMemo(() => {
    if (!groupedTeamRows.length) return [];
    const byKey = new Map(groupedTeamRows.map((row) => [row.key, row]));
    return groupedTeamRows.filter((row) => {
      let parentKey = row.parentKey;
      while (parentKey) {
        if (!expandedGroupKeys[parentKey]) return false;
        const parentRow = byKey.get(parentKey);
        parentKey = parentRow?.parentKey || null;
      }
      return true;
    });
  }, [expandedGroupKeys, groupedTeamRows]);

  useEffect(() => {
    setExpandedGroupKeys((prev) => {
      const groupedKeySet = new Set(groupedTeamRows.map((row) => row.key));
      let changed = false;
      const next = {};
      Object.entries(prev).forEach(([key, isExpanded]) => {
        if (isExpanded && groupedKeySet.has(key)) {
          next[key] = true;
        } else if (isExpanded && !groupedKeySet.has(key)) {
          changed = true;
        }
      });
      if (!changed && Object.keys(next).length === Object.keys(prev).length) return prev;
      return next;
    });
  }, [groupedTeamRows]);

  const toggleGroupRow = useCallback((rowKey) => {
    setExpandedGroupKeys((prev) => {
      if (prev[rowKey]) {
        const next = { ...prev };
        delete next[rowKey];
        return next;
      }
      return { ...prev, [rowKey]: true };
    });
  }, []);
  const todayLabel = new Date().toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  const orderedDuringOptions = useMemo(
    () => (Array.isArray(pulseTimepointOptions)
      ? pulseTimepointOptions.filter((option) => option.phase === 'during')
      : []),
    [pulseTimepointOptions]
  );

  useEffect(() => {
    if (selectedTrendDuringIds !== null) return;
    if (orderedDuringOptions.length === 0) return;
    // Default to just the most recent During checkpoint, matching the
    // single "During-Change" point Trend Analysis has always shown —
    // admins can tick additional checkpoints in the picker below.
    setSelectedTrendDuringIds([orderedDuringOptions[0].id]);
  }, [orderedDuringOptions, selectedTrendDuringIds]);

  function toggleTrendDuringId(sessionId) {
    setSelectedTrendDuringIds((prev) => {
      const current = prev || [];
      return current.includes(sessionId)
        ? current.filter((id) => id !== sessionId)
        : [...current, sessionId];
    });
  }

  const selectedDuringIndex = useMemo(() => {
    if (pulseTimepoint !== 'during') return -1;
    if (!orderedDuringOptions.length) return -1;
    if (pulseDuringSessionId) {
      return orderedDuringOptions.findIndex((option) => option.id === pulseDuringSessionId);
    }
    if (pulseDuringDate) {
      return orderedDuringOptions.findIndex((option) => option.dateKey === pulseDuringDate);
    }
    return -1;
  }, [orderedDuringOptions, pulseDuringDate, pulseDuringSessionId, pulseTimepoint]);
  const selectedDuringOption = selectedDuringIndex >= 0 ? orderedDuringOptions[selectedDuringIndex] : null;
  const includeSelectedDuringDate = Boolean(selectedDuringOption && !selectedDuringOption.isSystemGeneratedDuring);
  const selectedTimepointLabel = formatPulseTimepointLabel(
    pulseTimepoint,
    pulseDuringDate,
    includeSelectedDuringDate
  );
  const reportDateLabel = new Date().toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const orderedTrendStages = useMemo(() => {
    const emptyStage = (key, label) => ({
      key,
      label,
      available: false,
      adoptionScore: null,
      sponsorshipScore: null,
      quadrant: '--',
      receivedAvg: null,
      capacityAvg: null,
      loadBands: {
        Sustainable: 0,
        Stretched: 0,
        'At Capacity': 0,
        Overloaded: 0,
      },
      chainStates: {
        'Chain Functioning': 0,
        'Breaking at Manager Level': 0,
        'Managers Resilient, Under-Supported': 0,
        'Sponsorship Failed at Both Levels': 0,
      },
      dimensions: {
        employee: Object.fromEntries(DIMENSION_ORDER.map((id) => [id, null])),
        manager: Object.fromEntries(DIMENSION_ORDER.map((id) => [id, null])),
      },
      employeeSponsorshipAvg: null,
      managerSponsorshipAvg: null,
      perceptionGap: null,
    });

    const selectedDuringSorted = (selectedTrendDuringIds || [])
      .map((id) => orderedDuringOptions.find((option) => option.id === id))
      .filter(Boolean)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const multipleDuring = selectedDuringSorted.length > 1;

    const preSnapshot = trendSnapshots[TREND_PRE_KEY];
    const postSnapshot = trendSnapshots[TREND_POST_KEY];

    const fullOrder = [
      preSnapshot || emptyStage(TREND_PRE_KEY, 'Pre-Change'),
      ...selectedDuringSorted.map((option) => {
        const key = trendDuringKey(option.id);
        const label = multipleDuring
          ? `During-Change · ${formatTrendCheckpointDate(option.dateKey)}`
          : 'During-Change';
        const snapshot = trendSnapshots[key];
        return snapshot ? { ...snapshot, label } : emptyStage(key, label);
      }),
      postSnapshot || emptyStage(TREND_POST_KEY, 'Post-Change'),
    ];
    const availableStages = fullOrder.filter((stage) => stage.available);
    return availableStages.length > 0 ? availableStages : fullOrder;
  }, [trendSnapshots, selectedTrendDuringIds, orderedDuringOptions]);
  const trendDivergenceFlags = useMemo(
    () => buildCrossStageDivergenceFlags(orderedTrendStages, 1.0, DIMENSION_ORDER),
    [orderedTrendStages]
  );
  const trendDivergenceEmptyState = useMemo(
    () => describeDivergenceEmptyState(orderedTrendStages, trendDivergenceFlags, DIMENSION_ORDER),
    [orderedTrendStages, trendDivergenceFlags]
  );
  const scoreCardSignals = dashboard?.scoreCardSignals || {};
  const adoptionScoreCardSignal = scoreCardSignals.adoption || {};
  const sponsorshipScoreCardSignal = scoreCardSignals.sponsorship || {};
  const likelihoodSignal = dashboard?.likelihoodSignal || {};
  const quadrantSignal = dashboard?.quadrantSignal || {};
  const quadrantSignalText = String(
    quadrantSignal.text
    || quadrantSignal.fallback
    || 'The quadrant distribution shows what proportion of the organisation currently has the conditions in place to absorb and sustain this change. Review the Optimal percentage against the largest deficit segment to understand the scale of intervention required before this programme can proceed with confidence.'
  ).trim();
  const quadrantBannerVariant = (() => {
    const fromBackend = String(quadrantSignal.bannerVariant || '').trim().toLowerCase();
    if (fromBackend === 'red' || fromBackend === 'amber' || fromBackend === 'green') {
      return fromBackend;
    }
    const segments = [
      { name: 'Optimal', percent: Number(quadrants.find((q) => q.name === 'Optimal')?.percent) || 0, priority: 0 },
      { name: 'High Risk', percent: Number(quadrants.find((q) => q.name === 'High Risk')?.percent) || 0, priority: 1 },
      { name: 'Capable but Wary', percent: Number(quadrants.find((q) => q.name === 'Capable but Wary')?.percent) || 0, priority: 2 },
      { name: 'Motivated but Lost', percent: Number(quadrants.find((q) => q.name === 'Motivated but Lost')?.percent) || 0, priority: 2 },
    ].sort((a, b) => {
      if (b.percent !== a.percent) return b.percent - a.percent;
      return a.priority - b.priority;
    });
    const largest = segments[0];
    if (!largest || largest.percent <= 0 || largest.name === 'Optimal') return 'green';
    const nonOptimal = [
      { name: 'High Risk', percent: Number(quadrants.find((q) => q.name === 'High Risk')?.percent) || 0, priority: 0 },
      { name: 'Capable but Wary', percent: Number(quadrants.find((q) => q.name === 'Capable but Wary')?.percent) || 0, priority: 1 },
      { name: 'Motivated but Lost', percent: Number(quadrants.find((q) => q.name === 'Motivated but Lost')?.percent) || 0, priority: 1 },
    ]
      .filter((entry) => entry.percent > 0)
      .sort((a, b) => {
        if (b.percent !== a.percent) return b.percent - a.percent;
        return a.priority - b.priority;
      });
    if (nonOptimal[0]?.name === 'High Risk') return 'red';
    return 'amber';
  })();
  const executiveSummary = dashboard?.executiveSummary || null;
  const executiveSignalText = (dashboard?.soWhat || dashboard?.narrative || '').trim();
  const micDropScenarios = Array.isArray(executiveSummary?.scenarios) ? executiveSummary.scenarios : [];
  const executiveSubhead = String(executiveSummary?.subhead || '').trim();
  const adoptionOverviewBlurb = adoptionScore != null
    ? (adoptionScoreCardSignal.blurb
      || `Average adoption readiness is ${formatScore(adoptionScore)}/40, which is ${adoptionScore >= threshold ? 'above' : 'below'} the ${threshold}/40 threshold for execution readiness.`)
    : 'Adoption readiness score is not available for this timepoint yet.';
  const sponsorshipOverviewBlurb = sponsorshipScore != null
    ? (sponsorshipScoreCardSignal.blurb
      || `Average sponsorship credibility is ${formatScore(sponsorshipScore)}/40, which is ${sponsorshipScore >= threshold ? 'above' : 'below'} the ${threshold}/40 leadership support threshold.`)
    : 'Sponsorship credibility score is not available for this timepoint yet.';
  const adoptionWhyThisMatters = adoptionScoreCardSignal.text
    || adoptionScoreCardSignal.fallback
    || executiveSignalText
    || insightCards[0]?.body
    || 'Use this as a readiness signal for whether people can absorb change at the current pace.';
  const sponsorshipWhyThisMatters = sponsorshipScoreCardSignal.text
    || sponsorshipScoreCardSignal.fallback
    || sponsorshipSignals?.subScores?.text
    || sponsorshipExecutiveSignal
    || executiveSignalText
    || 'Use this to gauge whether managers can actively sponsor change across their teams.';
  // insufficient_data (too few respondents in the current scope/filter to
  // return a real score — see DASHBOARD_MIN_SAMPLE_SIZE) must read as
  // distinct from a genuine "Not Cleared" verdict, not collapse into it.
  // After the change (Post) the question is how it landed, not whether to
  // launch, so the headline and verdict read differently there.
  const isPostStage = pulseTimepoint === 'completed';
  const launchStatusLabel =
    kpis.launchVerdict === 'insufficient_data'
      ? 'Insufficient Data'
      : isPostStage
        ? (kpis.launchVerdict === 'cleared' ? 'Landed well' : 'Did not land well')
        : (kpis.launchVerdict === 'cleared' ? 'Cleared to Launch' : 'Not Cleared');
  const likelihoodHeading = isPostStage ? 'How did this change land?' : 'Likelihood of Success?';
  const eventLikelihoodHeading = isPostStage ? 'How did this change land?' : EVENT_HEADINGS.likelihood;
  const likelihoodSignalText = String(
    likelihoodSignal.text
    || likelihoodSignal.fallback
    || executiveSubhead
    || executiveSignalText
    || ''
  ).trim();
  const topCardTotalResponses = managerFocusedTopCard ? (kpis.completedManagers ?? 0) : (kpis.completedTotal ?? 0);
  const topCardInvitedTotal = managerFocusedTopCard ? (kpis.invitedManagers ?? 0) : (kpis.invitedTotal ?? 0);
  const topCardParticipationRate = managerFocusedTopCard ? kpis.managerParticipationRate : kpis.participationRate;
  const topCardEmployeeResponses = managerFocusedTopCard ? (kpis.completedManagers ?? 0) : (kpis.completedEmployees ?? 0);
  const topCardInvitedEmployees = managerFocusedTopCard ? (kpis.invitedManagers ?? 0) : (kpis.invitedEmployees ?? 0);
  const topCardManagerResponses = kpis.completedManagers ?? 0;
  const topCardInvitedManagers = kpis.invitedManagers ?? 0;
  // D-024: these tiles only ever render in Manager View (see
  // showTopSummaryScoreKpis below), directly under a banner promising
  // "Scores on this page reflect manager responses only" -- but they read
  // kpis.adoptionScore/sponsorshipScore, the same org-wide figures the
  // Organisation View uses, so a manager cohort with a very different
  // profile from the wider org still showed identical numbers here. No
  // manager-cohort equivalent of the wave-over-wave delta exists yet, so
  // that's left blank rather than paired with a now-correct score.
  const managerCohort = dashboard?.sponsorshipAnalysis?.cohort || {};
  // RED-064: below the floor the backend withholds every manager-cohort
  // figure; say so plainly rather than rendering empty bars and zeros.
  const managerCohortWithheld = managerCohort.sampleSizeMet === false;
  const managerCohortMinSample = Number.isFinite(managerCohort.minSampleSize) ? managerCohort.minSampleSize : 5;
  const topCardAdoptionScore = managerFocusedTopCard ? managerCohort.managerAdoptionAvg ?? null : kpis.adoptionScore;
  const topCardSponsorshipScore = managerFocusedTopCard
    ? managerCohort.managerSponsorshipAvg ?? null
    : kpis.sponsorshipScore;
  const topCardAdoptionDelta = managerFocusedTopCard ? null : kpis.adoptionDelta;
  const topCardSponsorshipDelta = managerFocusedTopCard ? null : kpis.sponsorshipDelta;
  useEffect(() => {
    const previous = document.title;
    const client = String(org?.name ?? '').trim() || 'Client';
    document.title = `Rhythm Engine · ${pageTitle} | ${client}`;
    return () => {
      document.title = previous;
    };
  }, [pageTitle, org?.name]);

  const loadDashboard = useCallback(async () => {
    const requestId = loadRequestIdRef.current + 1;
    loadRequestIdRef.current = requestId;
    setLoading(true);
    setError('');

    const params = {};
    if (pulseTimepoint === 'pre' || pulseTimepoint === 'during' || pulseTimepoint === 'completed') {
      params.timepoint = pulseTimepoint;
    }
    if (pulseTimepoint === 'during' && pulseDuringDate) {
      params.duringDate = pulseDuringDate;
    }
    if (pulseTimepoint === 'during' && pulseDuringSessionId) {
      params.duringSessionId = pulseDuringSessionId;
    }
    if (selectedManagerIds.length > 0) {
      params.managerIds = selectedManagerIds.join(',');
      params.includeManagerSelf = includeManagerSelf ? 'true' : 'false';
    }

    try {
      const { response } = await fetchPulseDashboardWithRetry(orgId, params);
      if (requestId !== loadRequestIdRef.current) return;

      const data = response?.data || null;
      setDashboard(data);
      setPulseManagerOptions(data?.managers || []);

      if (typeof setPulseSelectedManagerIds === 'function') {
        const availableIds = new Set((data?.managers || []).map((m) => m.id));
        setPulseSelectedManagerIds((current) => {
          const list = Array.isArray(current) ? current : [];
          const filtered = list.filter((id) => availableIds.has(id));
          const unchanged =
            filtered.length === list.length && filtered.every((id, idx) => id === list[idx]);
          return unchanged ? list : filtered;
        });
      }
    } catch (failure) {
      if (requestId !== loadRequestIdRef.current) return;
      const cause = failure?.originalError || failure;
      const attempts = Number(failure?.retryAttempts || 1);
      setError(pulseDashboardErrorText(cause, attempts));
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [
    orgId,
    pulseTimepoint,
    pulseDuringDate,
    pulseDuringSessionId,
    selectedManagerIds,
    includeManagerSelf,
    setPulseManagerOptions,
    setPulseSelectedManagerIds,
  ]);

  useEffect(() => {
    if (!pulseEnabled) return;
    loadDashboard();
  }, [pulseEnabled, loadDashboard]);

  const loadTrendAnalysis = useCallback(async () => {
    if (!pulseEnabled || !trendAnalysisVisible) {
      setTrendSnapshots({});
      setTrendSignals({});
      setTrendError('');
      setTrendLoading(false);
      return;
    }

    setTrendLoading(true);
    setTrendError('');
    try {
      const sharedParams = {};
      if (selectedManagerIds.length > 0) {
        sharedParams.managerIds = selectedManagerIds.join(',');
        sharedParams.includeManagerSelf = includeManagerSelf ? 'true' : 'false';
      }

      // Pre/Post are the two canonical singleton checkpoints. During is
      // whatever the admin has ticked in the checkpoint picker — each gets
      // its own request via duringSessionId so it plots as its own point,
      // rather than always collapsing every active During session into one
      // bucket. Falls back to the newest During checkpoint if nothing has
      // been explicitly selected yet.
      const duringIds = selectedTrendDuringIds && selectedTrendDuringIds.length > 0
        ? selectedTrendDuringIds
        : (orderedDuringOptions[0] ? [orderedDuringOptions[0].id] : []);
      const duringIdsSorted = duringIds
        .map((id) => orderedDuringOptions.find((option) => option.id === id))
        .filter(Boolean)
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        .map((option) => option.id);

      const requests = [
        { key: TREND_PRE_KEY, label: 'Pre-Change', params: { ...sharedParams, timepoint: 'pre' } },
        ...duringIdsSorted.map((id) => ({
          key: trendDuringKey(id),
          label: 'During-Change',
          params: { ...sharedParams, timepoint: 'during', duringSessionId: id },
        })),
        { key: TREND_POST_KEY, label: 'Post-Change', params: { ...sharedParams, timepoint: 'completed' } },
      ];

      const results = await Promise.allSettled(
        requests.map((r) => api.get(`/api/platform/organizations/${orgId}/rhythm-engine-dashboard`, { params: r.params }))
      );

      const snapshotMap = {};
      results.forEach((result, idx) => {
        const { key, label } = requests[idx];
        if (result.status === 'fulfilled' && result.value?.data) {
          snapshotMap[key] = buildTrendStageSnapshot(key, label, result.value.data);
        }
      });

      if (Object.keys(snapshotMap).length === 0) {
        throw new Error('No trend data returned');
      }

      let nextSignals = {};
      try {
        const { data } = await api.post(`/api/platform/organizations/${orgId}/pulse-trend-signals`, {
          stages: Object.values(snapshotMap),
        });
        if (data?.signals && typeof data.signals === 'object') {
          nextSignals = data.signals;
        }
      } catch {
        nextSignals = {};
      }

      setTrendSnapshots(snapshotMap);
      setTrendSignals(nextSignals);
    } catch {
      setTrendSnapshots({});
      setTrendSignals({});
      setTrendError('Could not load trend analysis data.');
    } finally {
      setTrendLoading(false);
    }
  }, [
    includeManagerSelf,
    orderedDuringOptions,
    orgId,
    pulseEnabled,
    selectedManagerIds,
    selectedTrendDuringIds,
    trendAnalysisVisible,
  ]);

  useEffect(() => {
    loadTrendAnalysis();
  }, [loadTrendAnalysis]);

  useEffect(() => {
    if (!pulseEnabled) return;
    let cancelled = false;

    (async () => {
      try {
        const timepoint = normalizeInviteTimepoint(pulseTimepoint);
        const params = { timepoint };
        if (timepoint === 'mid' && pulseDuringSessionId) {
          params.duringSessionId = pulseDuringSessionId;
        }
        const { data } = await api.get(
          `/api/platform/organizations/${orgId}/rhythm-engine-link-invites`,
          { params }
        );
        if (cancelled) return;
        const rows = Array.isArray(data?.invites) ? data.invites : [];
        const nextMap = {};
        rows
          .filter((row) => row?.surveyRole === 'manager')
          .forEach((row) => {
            nextMap[row.id] = Array.isArray(row.groupValues) ? row.groupValues : [];
          });
        setGroupInviteMap(nextMap);
      } catch {
        if (!cancelled) setGroupInviteMap({});
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [orgId, pulseEnabled, pulseTimepoint, pulseDuringSessionId]);

  const loadReports = useCallback(async () => {
    if (!pulseEnabled) {
      setReports([]);
      setReportsError('');
      setReportsLoading(false);
      return;
    }

    setReportsLoading(true);
    setReportsError('');
    try {
      const base = crmAppBaseUrl();
      const { data } = await api.get(`${base}/api/reports`, {
        params: { org_id: orgId, limit: 50 },
      });
      setReports(Array.isArray(data?.reports) ? data.reports : []);
    } catch (requestError) {
      setReports([]);
      setReportsError(requestError?.response?.data?.error || 'Could not load report history.');
    } finally {
      setReportsLoading(false);
    }
  }, [orgId, pulseEnabled]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  async function downloadPastReport(report) {
    const reportId = report?.id;
    setReportsError('');
    try {
      const base = crmAppBaseUrl();
      const { data } = await api.get(`${base}/api/reports/${reportId}/download-link`);
      const downloadUrl = data?.download_url;
      if (!downloadUrl) throw new Error('Missing download URL');

      const response = await api.get(`${base}${downloadUrl}`, {
        responseType: 'blob',
      });
      const blob = new Blob([response.data], {
        type: response?.headers?.['content-type'] || 'application/octet-stream',
      });
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.href = url;
      // RED-055: this saved every past report as "<client>-report" with no
      // extension, so a PDF from the history list was not recognised as a
      // PDF and would not open. Same filename rule as a fresh download.
      link.download = buildReportDownloadFilename({
        organization: { slug: org.slug || org.id },
        stage: report?.stage,
        format: report?.format,
      });
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (downloadError) {
      setReportsError(await readDownloadErrorMessage(downloadError));
    }
  }

  if (!pulseEnabled) {
    return (
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Rhythm Engine</h2>
        <p className="muted" style={{ marginBottom: 0 }}>
          Rhythm Engine is not enabled for this client.
        </p>
      </div>
    );
  }

  const eventChainRows = eventActive
    ? rankChainRowsByRisk(dashboard?.sponsorshipAnalysis?.section5?.rows || [])
    : dashboard?.sponsorshipAnalysis?.section5?.rows || [];
  const shownChainRows = eventActive && !eventShowAllChainTeams
    ? eventChainRows.slice(0, EVENT_LIST_LIMIT)
    : eventChainRows;
  const eventGroupedRows = eventActive
    ? limitGroupedRowsByRisk(visibleGroupedTeamRows, { showAll: eventShowAllTeams })
    : null;
  const shownGroupedRows = eventGroupedRows ? eventGroupedRows.rows : visibleGroupedTeamRows;
  const headlineCopy = EVENT_QUADRANT_COPY[headlineQuadrant.name] || null;

  return (
    <div
      className={`pulse-prototype-page${eventActive ? ' event-mode-dash' : ''}${
        eventActive && brandUsesLightText(eventTheme) ? ' brand-light-text' : ''
      }`}
      style={eventActive ? brandStyleVars(eventTheme) : undefined}
    >
      {eventActive && showTopSummaryCard ? (
        <section className="card event-dash-header">
          {clientLogoUrl ? <img src={clientLogoUrl} alt="" className="event-dash-header__logo" /> : null}
          <div className="event-dash-header__titles">
            <h2 className="event-dash-header__title">{eventModeInfo.changeName || org?.name || pageTitle}</h2>
            <p className="event-dash-header__meta">
              {pageTitle} · {selectedTimepointLabel}
              {showingSponsorshipOnly ? ' · managers only' : ''}
            </p>
          </div>
          <p className="event-dash-header__responses">
            <strong>{formatPercent(topCardParticipationRate)} responded</strong> ({topCardTotalResponses} of {topCardInvitedTotal})
            {managerFocusedTopCard ? null : (
              <>
                <br />
                Staff {topCardEmployeeResponses} · Managers {topCardManagerResponses}
              </>
            )}
          </p>
          <button type="button" className="btn btn-ghost" onClick={loadDashboard} disabled={loading}>
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </section>
      ) : null}
      {!eventActive && showTopSummaryCard ? (
        <section className="pulse-clean-header card">
        <div className="pulse-clean-header__top">
          <div>
            <p className="pulse-clean-header__eyebrow">Client Administration</p>
            <div className="pulse-clean-header__title-row">
              <h2 className="pulse-clean-header__title">{pageTitle}</h2>
              {showingSponsorshipOnly ? (
                <span className="pulse-clean-header__cohort-pill">Manager Cohort Only</span>
              ) : null}
            </div>
            <p className="pulse-clean-header__timepoint">{selectedTimepointLabel}</p>
          </div>
          <div className="pulse-clean-header__meta">
            <span className="pulse-clean-header__chip">Client Worksheets</span>
            <span className="pulse-clean-header__chip">Results {new Date().getFullYear()}</span>
            <span className="pulse-clean-header__chip">Reports</span>
            <span className="pulse-clean-header__date">{todayLabel}</span>
            <button type="button" className="btn btn-ghost" onClick={loadDashboard} disabled={loading}>
              {loading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        </div>
        {showingSponsorshipOnly ? (
          <div className="pulse-clean-header__cohort-banner">
            {'MANAGER COHORT VIEW \u2014 Scores on this page reflect manager responses only and will differ from organisation-wide figures.'}
          </div>
        ) : null}

        <div
          className={`pulse-clean-header__kpis${showingFullDashboard ? ' pulse-clean-header__kpis--with-verdict' : ''}${
            managerFocusedTopCard ? ' pulse-clean-header__kpis--manager' : ''
          }`}
        >
          <div className="pulse-clean-header__kpi">
            {/* Manager View is manager-only, so its single response tile is the
                manager count; the Employee/Manager split tiles below only make
                sense on the organisation-wide views. */}
            <p className="pulse-clean-header__kpi-label">{managerFocusedTopCard ? 'Manager Responses' : 'Total Responses'}</p>
            <p className="pulse-clean-header__kpi-value">{topCardTotalResponses}</p>
            <p className="pulse-clean-header__kpi-meta">of {topCardInvitedTotal} invited</p>
            <p className={`pulse-clean-header__kpi-delta pulse-clean-header__kpi-delta--${deltaTone(topCardParticipationRate)}`}>
              {formatPercent(topCardParticipationRate)}
            </p>
          </div>
          {managerFocusedTopCard ? null : (
          <>
          <div className="pulse-clean-header__kpi">
            <p className="pulse-clean-header__kpi-label">Employee Responses</p>
            <p className="pulse-clean-header__kpi-value">{topCardEmployeeResponses}</p>
            <p className="pulse-clean-header__kpi-meta">of {topCardInvitedEmployees ?? 0}</p>
          </div>
          <div className="pulse-clean-header__kpi">
            <p className="pulse-clean-header__kpi-label">Manager Responses</p>
            <p className="pulse-clean-header__kpi-value">{topCardManagerResponses}</p>
            <p className="pulse-clean-header__kpi-meta">of {topCardInvitedManagers} invited</p>
            <p className={`pulse-clean-header__kpi-delta pulse-clean-header__kpi-delta--${deltaTone(kpis.managerParticipationRate)}`}>
              {formatPercent(kpis.managerParticipationRate)}
            </p>
          </div>
          </>
          )}
          {showTopSummaryScoreKpis ? (
            <>
              <div className="pulse-clean-header__kpi">
                <p className="pulse-clean-header__kpi-label">Avg Adoption Score</p>
                <p className="pulse-clean-header__kpi-value">{formatScore(topCardAdoptionScore)}</p>
                <p className="pulse-clean-header__kpi-meta">/40 this timepoint</p>
                <p className={`pulse-clean-header__kpi-delta pulse-clean-header__kpi-delta--${deltaTone(topCardAdoptionDelta)}`}>
                  {formatDelta(topCardAdoptionDelta)}
                </p>
              </div>
              <div className="pulse-clean-header__kpi">
                <p className="pulse-clean-header__kpi-label">Avg Sponsorship Score</p>
                <p className="pulse-clean-header__kpi-value">{formatScore(topCardSponsorshipScore)}</p>
                <p className="pulse-clean-header__kpi-meta">/40 this timepoint</p>
                <p className={`pulse-clean-header__kpi-delta pulse-clean-header__kpi-delta--${deltaTone(topCardSponsorshipDelta)}`}>
                  {formatDelta(topCardSponsorshipDelta)}
                </p>
              </div>
            </>
          ) : null}
          {showingFullDashboard ? (
            <div className="pulse-clean-header__kpi pulse-clean-header__kpi--verdict">
              <p className="pulse-clean-header__kpi-label">{isPostStage ? 'How it landed' : 'Likelihood of Success'}</p>
              <p
                className={`pulse-clean-header__verdict-pill pulse-clean-header__verdict-pill--${
                  kpis.launchVerdict === 'cleared'
                    ? 'cleared'
                    : kpis.launchVerdict === 'insufficient_data'
                      ? 'insufficient'
                      : 'not-cleared'
                }`}
                aria-live="polite"
              >
                {launchStatusLabel}
              </p>
            </div>
          ) : null}
        </div>

        {showTopSummarySponsorshipSignals ? (
          <div className="pulse-clean-header__score-callouts">
            <div className="pulse-clean-header__score-callout">
              <p className="pulse-clean-header__score-callout-label">
                {sponsorshipSignals?.headerAdoption?.cardLabel || 'Avg Adoption Score · Manager Cohort'}
              </p>
              <p className="pulse-clean-header__score-callout-text">
                {renderSignalMarkup(
                  sponsorshipSignals?.headerAdoption?.text
                  || (Number.isFinite(topCardAdoptionScore)
                    ? (topCardAdoptionScore >= threshold
                      ? 'The management layer is ready to absorb and drive adoption across teams.'
                      : 'The management layer needs support to build the adoption capability required for this change.')
                    : (managerCohortWithheld ? `Withheld: fewer than ${managerCohortMinSample} managers have responded.` : 'Adoption score data is not yet available for this cohort.'))
                )}
              </p>
            </div>
            <div className="pulse-clean-header__score-callout">
              <p className="pulse-clean-header__score-callout-label">
                {sponsorshipSignals?.headerSponsorship?.cardLabel || 'Avg Sponsorship Score · Manager Cohort'}
              </p>
              <p className="pulse-clean-header__score-callout-text">
                {renderSignalMarkup(
                  sponsorshipSignals?.headerSponsorship?.text
                  || (Number.isFinite(topCardSponsorshipScore)
                    ? (topCardSponsorshipScore >= threshold
                      ? 'Sponsorship credibility is strong — managers are receiving and passing on adequate leadership support.'
                      : 'Sponsorship credibility is below threshold — review which sub-score is weaker to identify where the chain is breaking.')
                    : (managerCohortWithheld ? `Withheld: fewer than ${managerCohortMinSample} managers have responded.` : 'Sponsorship score data is not yet available for this cohort.'))
                )}
              </p>
            </div>
          </div>
        ) : null}

        </section>
      ) : null}

      {showingFullDashboard && eventActive ? (
        <>
          <section className="event-dash-answer">
            <article className="card event-dash-tile">
              <p className="event-dash-tile__label">{eventLikelihoodHeading}</p>
              {orgSampleSizeMet ? (
                <>
                  <p className="event-dash-tile__value">
                    {headlineQuadrant.name} <small>{launchStatusLabel}</small>
                  </p>
                  {headlineCopy ? (
                    <p className="event-dash-tile__text">
                      {isPostStage ? EVENT_QUADRANT_POST_SUBTITLES[headlineQuadrant.name] || headlineCopy.subtitle : headlineCopy.subtitle}
                    </p>
                  ) : null}
                  {headlineCopy ? (
                    <p className="event-dash-tile__action">
                      {isPostStage ? EVENT_QUADRANT_POST_ACTIONS[headlineQuadrant.name] || headlineCopy.action : headlineCopy.action}
                    </p>
                  ) : null}
                  {!managerCohortWithheld && overloadedPercent > 10 ? (
                    <p className="event-dash-alert" role="alert">
                      <strong>Critical: {formatPercent(overloadedPercent)} of managers are overloaded.</strong>
                      <br />
                      Do not launch without addressing manager load first.
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="event-dash-tile__text">
                  Hidden to protect confidentiality: fewer than {minSampleSize} responses.
                </p>
              )}
            </article>
            {[
              [eventTileQuestions(isPostStage).adoption, 'Adoption readiness', adoptionScore],
              [eventTileQuestions(isPostStage).sponsorship, 'Sponsorship credibility', sponsorshipScore],
            ].map(([question, measure, score]) => (
              <article key={measure} className="card event-dash-tile">
                <p className="event-dash-tile__label">{question}</p>
                <p
                  className="event-dash-tile__value"
                  style={Number.isFinite(score) ? { color: score >= threshold ? 'var(--pulse-green)' : 'var(--pulse-red)' } : undefined}
                >
                  {formatScore(score)} <small>/40</small>
                </p>
                <p className="event-dash-tile__text">
                  {measure}:{' '}
                  <strong>
                    {Number.isFinite(score)
                      ? score >= threshold
                        ? `above the ${threshold}-point line`
                        : `below the ${threshold}-point line`
                      : 'not enough responses yet'}
                  </strong>
                </p>
              </article>
            ))}
          </section>

          <section className="card pulse-org-likelihood">
            {orgSampleSizeMet ? (
              <div className="pulse-clean-readiness__quadrants">
                {quadrants.map((quadrant) => (
                  <div
                    key={`event-${quadrant.name}`}
                    className={`pulse-clean-readiness__quadrant pulse-clean-readiness__quadrant--${quadrantTone(quadrant.name)}`}
                  >
                    <p className="pulse-clean-readiness__quadrant-percent">{formatPercent(quadrant.percent)}</p>
                    <p className="pulse-clean-readiness__quadrant-name">{quadrant.name}</p>
                    {EVENT_QUADRANT_COPY[quadrant.name] ? (
                      <p className="pulse-clean-readiness__quadrant-desc">
                        {isPostStage
                          ? EVENT_QUADRANT_POST_SUBTITLES[quadrant.name]
                          : EVENT_QUADRANT_COPY[quadrant.name].subtitle}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="pulse-sa-card__explainer" role="note" style={{ margin: 0 }}>
                Hidden to protect confidentiality: fewer than {minSampleSize} responses.
              </p>
            )}
            {micDropScenarios.length > 0 ? (
              <details className="event-survey__why" style={{ marginTop: '0.5rem', marginBottom: 0 }}>
                <summary>See scenarios ({micDropScenarios.length})</summary>
                <div className="pulse-clean-exec__scenarios" style={{ margin: '0 0.6rem 0.6rem' }}>
                  {micDropScenarios.map((scenario) => (
                    <article key={scenario.id} className="pulse-clean-exec__scenario">
                      <p className="pulse-clean-exec__scenario-tag">{scenario.tag}</p>
                      <h4 className="pulse-clean-exec__scenario-title">{scenario.title}</h4>
                      <p className="pulse-clean-exec__scenario-text">{scenario.textA}</p>
                      <p className="pulse-clean-exec__scenario-text">{scenario.textB}</p>
                      <p className="pulse-clean-exec__scenario-outcome">
                        <strong>Projected outcome:</strong> {scenario.outcome}
                      </p>
                    </article>
                  ))}
                </div>
              </details>
            ) : null}
          </section>
        </>
      ) : null}

      {showingFullDashboard && !eventActive ? (
        <>
          <section className="pulse-org-overview">
            <article className="card pulse-org-overview__score-card">
              <div className="pulse-org-overview__header">
                <h3 className="pulse-org-overview__title">{isPostStage ? 'Were your people ready?' : 'Are your people ready?'}</h3>
                <span className="pulse-org-overview__corner-badge" aria-label="Card marker A">A</span>
              </div>
              <p
                className="pulse-org-overview__score"
                style={
                  Number.isFinite(adoptionScore)
                    ? { color: adoptionScore >= 28 ? '#1E855D' : '#E52235' }
                    : undefined
                }
              >
                {formatScore(adoptionScore)}
              </p>
              <p className="pulse-org-overview__score-meta">Adoption Readiness /40</p>
              <p className="pulse-org-overview__blurb">{adoptionOverviewBlurb}</p>
              {Number.isFinite(adoptionScore) ? (
                <p className="pulse-org-overview__threshold-context">
                  The 28-point threshold represents an average score of 3.5 across the eight adoption questions (two for each of the four dimensions, 1A to 1D) &mdash; the point at which the cohort as a whole is leaning positively rather than sitting on the fence. This score is {adoptionScore >= threshold ? 'above' : 'below'} it.
                </p>
              ) : null}
              <div className="pulse-org-overview__measures">
                <p className="pulse-org-overview__measures-label">What it measures</p>
                <p className="pulse-org-overview__measures-text">
                  Composite of four employee-survey dimensions, each scored 1&ndash;5 and rolled up to a 0&ndash;{40} scale. The {threshold}/40 line is the readiness floor for absorbing change at the current pace.
                </p>
                <ul className="pulse-org-overview__measures-list">
                  <li><span className="pulse-org-overview__measures-id">1A</span> Competence &amp; Capability</li>
                  <li><span className="pulse-org-overview__measures-id">1B</span> Change Track Record</li>
                  <li><span className="pulse-org-overview__measures-id">1C</span> Change Load / Capacity</li>
                  <li><span className="pulse-org-overview__measures-id">1D</span> Manager as Enabler</li>
                </ul>
              </div>
              <div className="pulse-org-overview__signal">
                <p className="pulse-org-overview__signal-label">Why this matters</p>
                <p className="pulse-org-overview__signal-text">{renderSignalMarkup(adoptionWhyThisMatters)}</p>
              </div>
            </article>
            <article className="card pulse-org-overview__score-card">
              <div className="pulse-org-overview__header">
                <h3 className="pulse-org-overview__title">
                  {isPostStage ? 'Did your managers drive the change?' : 'Can your managers drive the change?'}
                </h3>
                <span className="pulse-org-overview__corner-badge" aria-label="Card marker B">B</span>
              </div>
              <p
                className="pulse-org-overview__score"
                style={
                  Number.isFinite(sponsorshipScore)
                    ? { color: sponsorshipScore >= 28 ? '#1E855D' : '#E52235' }
                    : undefined
                }
              >
                {formatScore(sponsorshipScore)}
              </p>
              <p className="pulse-org-overview__score-meta">Sponsorship Credibility /40</p>
              <p className="pulse-org-overview__blurb">{sponsorshipOverviewBlurb}</p>
              {Number.isFinite(sponsorshipScore) ? (
                <p className="pulse-org-overview__threshold-context">
                  The 28-point threshold represents an average score of 3.5 across the eight sponsorship questions (two for each of the four dimensions, 2A to 2D) &mdash; the point at which the cohort as a whole is leaning positively rather than sitting on the fence. This score is {sponsorshipScore >= threshold ? 'above' : 'below'} it.
                </p>
              ) : null}
              <div className="pulse-org-overview__measures">
                <p className="pulse-org-overview__measures-label">What it measures</p>
                <p className="pulse-org-overview__measures-text">
                  Composite of <strong>Sponsorship Received</strong> (how visibly senior leaders are modelling the change &mdash; /20) and <strong>Sponsorship Capacity</strong> (whether managers have the load and conditions to pass sponsorship downward &mdash; /20). The {threshold}/40 line is the credibility floor for sustaining momentum through managers.
                </p>
                <ul className="pulse-org-overview__measures-list">
                  <li><span className="pulse-org-overview__measures-id">2A</span> Visible Sponsorship</li>
                  <li><span className="pulse-org-overview__measures-id">2B</span> Walk the Talk</li>
                  <li><span className="pulse-org-overview__measures-id">2C</span> Honest Communication</li>
                  <li><span className="pulse-org-overview__measures-id">2D</span> Psychological Safety</li>
                </ul>
              </div>
              <div className="pulse-org-overview__signal">
                <p className="pulse-org-overview__signal-label">Why this matters</p>
                <p className="pulse-org-overview__signal-text">{renderSignalMarkup(sponsorshipWhyThisMatters)}</p>
              </div>
            </article>
          </section>

          <section className="card pulse-org-likelihood">
            <div className="pulse-org-likelihood__header">
              <p className="pulse-org-likelihood__eyebrow">{org?.name || 'Client'} · {reportDateLabel}</p>
              <div className="pulse-org-likelihood__title-row">
                <h3 className="pulse-org-likelihood__title">{likelihoodHeading}</h3>
                <span className="pulse-org-overview__corner-badge" aria-label="Card marker C">C</span>
              </div>
            </div>
            <div className="pulse-sa-card" style={{ marginBottom: 0 }}>
              <p className="pulse-sa-card__label">Quadrant Journey</p>
              <p className="pulse-sa-card__explainer">
                Quadrant classification tracks whether score movement is improving toward Optimal or drifting into higher risk states.
              </p>
              <div className="pulse-trend-card__measure" role="note" aria-label="What this measures">
                <p className="pulse-trend-card__measure-label">What this measures</p>
                <p className="pulse-trend-card__measure-text">
                  The quadrant is determined by crossing two scores: Adoption Readiness (whether the organisation has the capability, capacity, and managerial support to absorb the change) and Sponsorship Credibility (whether leadership is visibly and credibly driving it). Optimal means both are strong; High Risk means both are weak; Capable but Wary means sponsorship is strong but adoption is not; Motivated but Lost means adoption is strong but sponsorship is not.
                </p>
              </div>
              {orgSampleSizeMet ? (
                <>
                  <div
                    className={`pulse-quadrant-signal pulse-quadrant-signal--${quadrantBannerVariant}`}
                    role="note"
                    aria-label="Quadrant signal banner"
                  >
                    <span className="pulse-quadrant-signal__label">Insight</span>
                    <p className="pulse-quadrant-signal__text">
                      {renderSignalMarkup(quadrantSignalText)}
                    </p>
                  </div>
                  <div className="pulse-clean-readiness__quadrants">
                    {quadrants.map((quadrant) => (
                      <div
                        key={`overview-${quadrant.name}`}
                        className={`pulse-clean-readiness__quadrant pulse-clean-readiness__quadrant--${quadrantTone(quadrant.name)}`}
                      >
                        <p className="pulse-clean-readiness__quadrant-percent">{formatPercent(quadrant.percent)}</p>
                        <p className="pulse-clean-readiness__quadrant-name">{quadrant.name}</p>
                        {(isPostStage ? QUADRANT_DESCRIPTORS_POST : QUADRANT_DESCRIPTORS)[quadrant.name] ? (
                          <p className="pulse-clean-readiness__quadrant-desc">
                            {(isPostStage ? QUADRANT_DESCRIPTORS_POST : QUADRANT_DESCRIPTORS)[quadrant.name][0]}
                            <br />
                            {(isPostStage ? QUADRANT_DESCRIPTORS_POST : QUADRANT_DESCRIPTORS)[quadrant.name][1]}
                          </p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                  <p className="pulse-sa-card__explainer" style={{ marginTop: '0.8rem' }}>
                    <strong>Score:</strong> {headlineQuadrant.name} ({formatPercent(headlineQuadrant.percent)}{headlineQuadrant.fromOrgAverage ? ' of respondents' : ''})
                  </p>
                  <p className="pulse-sa-card__explainer" style={{ marginTop: '0.35rem' }}>
                    <strong>What it means:</strong> {renderSignalMarkup(
                      likelihoodSignalText || 'Use the dominant quadrant to prioritise intervention and launch pacing.'
                    )}
                  </p>
                </>
              ) : (
                <p className="pulse-sa-card__explainer" role="note">
                  Insufficient data: this view has fewer than {minSampleSize} respondents, so quadrant
                  and score results are hidden to keep individual responses confidential. Results will
                  appear once at least {minSampleSize} responses are completed.
                </p>
              )}
            </div>

            {micDropScenarios.length > 0 ? (
              <div className="pulse-clean-exec__scenarios" style={{ marginTop: '1rem' }}>
                {micDropScenarios.map((scenario) => (
                  <article key={scenario.id} className="pulse-clean-exec__scenario">
                    <p className="pulse-clean-exec__scenario-tag">{scenario.tag}</p>
                    <h4 className="pulse-clean-exec__scenario-title">{scenario.title}</h4>
                    <p className="pulse-clean-exec__scenario-text">{scenario.textA}</p>
                    <p className="pulse-clean-exec__scenario-text">{scenario.textB}</p>
                    <p className="pulse-clean-exec__scenario-outcome">
                      <strong>Projected outcome:</strong> {scenario.outcome}
                    </p>
                  </article>
                ))}
              </div>
            ) : null}
          </section>
        </>
      ) : null}

      {error ? <p className="error">{error}</p> : null}
      {loading ? <p className="muted">Loading dashboard data...</p> : null}

      {showTrendSection ? (
        <>
          {orderedDuringOptions.length > 1 ? (
            <div className="card pulse-trend-checkpoint-picker" style={{ marginBottom: '1rem' }}>
              <p style={{ margin: '0 0 0.5rem', fontWeight: 600, fontSize: '0.9rem' }}>
                During checkpoints shown in Trend Analysis
              </p>
              <p className="muted" style={{ margin: '0 0 0.6rem', fontSize: '0.82rem' }}>
                Pre and Post are always included. Pick which During checkpoint(s) to plot alongside them —
                selecting several can make the 9 sections busier, so add only the ones you need to compare.
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem 1.2rem' }}>
                {orderedDuringOptions.map((option) => (
                  <label
                    key={option.id}
                    style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem', cursor: 'pointer' }}
                  >
                    <input
                      type="checkbox"
                      checked={(selectedTrendDuringIds || []).includes(option.id)}
                      onChange={() => toggleTrendDuringId(option.id)}
                    />
                    During · {formatTrendCheckpointDate(option.dateKey)}
                  </label>
                ))}
              </div>
            </div>
          ) : null}
          {eventActive ? (
            trendLoading ? (
              <p className="muted">Loading trend data...</p>
            ) : trendError ? (
              <p className="error">{trendError}</p>
            ) : (
              <EventTrendSummary
                stages={orderedTrendStages}
                levelLabels={groupLevelLabels}
                threshold={threshold}
                minSampleSize={minSampleSize}
              />
            )
          ) : (
            <>
              <PulseTrendAnalysisSection
                loading={trendLoading}
                error={trendError}
                orderedStages={orderedTrendStages}
                divergenceFlags={trendDivergenceFlags}
                divergenceEmptyState={trendDivergenceEmptyState}
                sectionSignals={trendSignals}
              />
              <TeamProgressChart stages={orderedTrendStages} threshold={threshold} minSampleSize={minSampleSize} />
            </>
          )}
        </>
      ) : null}

      {showReadinessSection ? (
        <section className="pulse-clean-readiness card">
        <div className="pulse-clean-readiness__cards">
          {insightCards.length > 0 ? (
            insightCards.map((card) => (
              <article key={card.title} className="pulse-clean-readiness__card">
                <p className="pulse-clean-readiness__card-label">{card.level || 'Insight'}</p>
                <h3 className="pulse-clean-readiness__card-title">{card.title}</h3>
                <p className="pulse-clean-readiness__card-body">{card.body}</p>
              </article>
            ))
          ) : (
            <article className="pulse-clean-readiness__card">
              <p className="pulse-clean-readiness__card-label">System</p>
              <h3 className="pulse-clean-readiness__card-title">No readiness alerts returned</h3>
              <p className="pulse-clean-readiness__card-body">
                This timepoint returned no prioritized readiness alerts from the backend.
              </p>
            </article>
          )}
        </div>
        </section>
      ) : null}

      {showScoresSection ? (
        <section className="pulse-clean-scores pulse-sa">
          {managerCohortWithheld ? (
            <div className="pulse-sa-card" role="note">
              <p className="pulse-sa-card__label">Manager Cohort · Insufficient Data</p>
              <p className="pulse-sa-card__explainer">
                Fewer than {managerCohortMinSample} managers have responded, so the manager scores, load
                bands, sponsorship chain states and team breakdown are withheld to keep individual
                responses confidential. They will appear once at least {managerCohortMinSample} managers
                have responded.
              </p>
            </div>
          ) : (
          <>
          {/* ─── SECTION 1: SUB-SCORE OVERVIEW ─── */}
          <div className={`pulse-sa-card${eventActive ? ' event-sa-scores' : ''}`}>
            <p className="pulse-sa-card__label">
              {eventActive
                ? 'Manager scores'
                : dashboard?.sponsorshipAnalysis?.section1?.cardLabel || 'AVG SCORE OVERVIEW · MANAGER COHORT ONLY'}
            </p>
            <p className="pulse-sa-card__explainer" hidden={eventActive}>
              {dashboard?.sponsorshipAnalysis?.section1?.explainer
                || "The two average scores shown here reflect the manager cohort only and will differ from organisation-wide figures. Together, they show whether sponsorship is flowing properly through your management layer: not just whether managers are supported from above, but whether they're equipped to pass that support down to their own teams. Both must be HIGH for the sponsorship chain to be considered functioning."}
            </p>
            <div className="pulse-sa-subscores">
              <article className="pulse-sa-subscore">
                <p className="pulse-sa-subscore__eyebrow">Sponsorship Received</p>
                <p
                  className="pulse-sa-subscore__score"
                  style={{ color: thresholdSignalColor(dashboard?.sponsorshipAnalysis?.section1?.received?.status) }}
                >
                  {formatScore(dashboard?.sponsorshipAnalysis?.section1?.received?.avg ?? null)}
                </p>
                <p className="pulse-sa-subscore__denom" hidden={eventActive}>
                  /{dashboard?.sponsorshipAnalysis?.section1?.received?.denominator || 20} points
                  &nbsp;&nbsp;{dashboard?.sponsorshipAnalysis?.section1?.received?.questionRangeLabel || 'MQ9 — MQ12'}
                </p>
                <div className="pulse-sa-track">
                  <span
                    style={{
                      width: `${dashboard?.sponsorshipAnalysis?.section1?.received?.trackPercent || 0}%`,
                      background: thresholdSignalColor(dashboard?.sponsorshipAnalysis?.section1?.received?.status),
                    }}
                  />
                </div>
                <span
                  className={`pulse-sa-threshold-tag pulse-sa-threshold-tag--${normalizeThresholdStatus(
                    dashboard?.sponsorshipAnalysis?.section1?.received?.status
                  )}`}
                >
                  {normalizeThresholdStatus(dashboard?.sponsorshipAnalysis?.section1?.received?.status) === 'above'
                    ? 'Above Threshold'
                    : 'Below Threshold'}
                </span>
                <div className="pulse-sa-subscore__what" hidden={eventActive}>
                  <p className="pulse-sa-subscore__what-label">What this measures</p>
                  <p>{dashboard?.sponsorshipAnalysis?.section1?.whatThisMeasures?.received
                    || 'Whether senior leaders are visibly modelling the change, staying present under pressure, communicating the rationale clearly, and speaking with one voice.'}</p>
                </div>
              </article>
              <article className="pulse-sa-subscore">
                <p className="pulse-sa-subscore__eyebrow">Sponsorship Capacity</p>
                <p
                  className="pulse-sa-subscore__score"
                  style={{ color: thresholdSignalColor(dashboard?.sponsorshipAnalysis?.section1?.capacity?.status) }}
                >
                  {formatScore(dashboard?.sponsorshipAnalysis?.section1?.capacity?.avg ?? null)}
                </p>
                <p className="pulse-sa-subscore__denom" hidden={eventActive}>
                  /{dashboard?.sponsorshipAnalysis?.section1?.capacity?.denominator || 20} points
                  &nbsp;&nbsp;{dashboard?.sponsorshipAnalysis?.section1?.capacity?.questionRangeLabel || 'MQ13 — MQ16'}
                </p>
                <div className="pulse-sa-track">
                  <span
                    style={{
                      width: `${dashboard?.sponsorshipAnalysis?.section1?.capacity?.trackPercent || 0}%`,
                      background: thresholdSignalColor(dashboard?.sponsorshipAnalysis?.section1?.capacity?.status),
                    }}
                  />
                </div>
                <span
                  className={`pulse-sa-threshold-tag pulse-sa-threshold-tag--${normalizeThresholdStatus(
                    dashboard?.sponsorshipAnalysis?.section1?.capacity?.status
                  )}`}
                >
                  {normalizeThresholdStatus(dashboard?.sponsorshipAnalysis?.section1?.capacity?.status) === 'above'
                    ? 'Above Threshold'
                    : 'Below Threshold'}
                </span>
                <div className="pulse-sa-subscore__what" hidden={eventActive}>
                  <p className="pulse-sa-subscore__what-label">What this measures</p>
                  <p>{dashboard?.sponsorshipAnalysis?.section1?.whatThisMeasures?.capacity
                    || 'Whether managers have the autonomy, organisational support, personal resilience, and change leadership skills to sponsor their own teams effectively.'}</p>
                </div>
              </article>
            </div>
            {!eventActive && sponsorshipSignals?.subScores?.text ? (
              <div className="pulse-sa-signal pulse-sa-signal--amber">
                <span className="pulse-sa-signal__label">Insight</span>
                {renderSignalMarkup(sponsorshipSignals.subScores.text)}
              </div>
            ) : null}
            <div className="pulse-sa-chain-verdict">
              <p className={`pulse-sa-chain-verdict__statement ${chainVerdictPresentation.className}`}>
                {chainVerdictPresentation.statement}
              </p>
              <p className="pulse-sa-chain-verdict__sub-label">
                {chainVerdictPresentation.subLabel || sponsorshipExecutiveSignal}
              </p>
            </div>
          </div>

          <div style={{ display: 'contents' }}>
          {/* ─── SECTION 2: MANAGER LOAD ─── */}
          <div className="pulse-sa-card">
            <p className="pulse-sa-card__label">
              {eventActive
                ? 'Manager load'
                : dashboard?.sponsorshipAnalysis?.section2?.cardLabel || 'Section 2 — Manager Load Report'}
            </p>
            <p className="pulse-sa-card__explainer" hidden={eventActive}>
              {dashboard?.sponsorshipAnalysis?.section2?.explainer
                || 'Measures the current capacity of each manager to absorb and lead additional change — scored from four questions about their workload, bandwidth, and self-reported saturation level.'}
            </p>
            <div className="pulse-sa-load-bar">
              {managerLoadDistribution.map((item) => (
                <span
                  key={item.band}
                  className={`pulse-sa-load-segment ${loadBandClassName(item.band)}`}
                  style={{ flex: Math.max(1, item.count) }}
                />
              ))}
            </div>
            {overloadedPercent > 10 ? (
              <span className="pulse-sa-inline-alert">⚠ CRITICAL — {formatPercent(overloadedPercent)} overloaded</span>
            ) : null}
            <div className="pulse-sa-load-grid">
              {managerLoadDistribution.map((item) => (
                <article key={item.band} className={`pulse-sa-load-cell ${loadBandClassName(item.band)}`}>
                  <p className="pulse-sa-load-cell__pct" style={{ color: loadBandColor(item.band) }}>
                    {formatPercent(item.percent)}
                  </p>
                  <p className="pulse-sa-load-cell__name">{item.band}</p>
                  <p className="pulse-sa-load-cell__desc">
                    {eventActive ? EVENT_LOAD_COPY[item.band] : loadBandDescription(item.band)}
                  </p>
                </article>
              ))}
            </div>
            {!eventActive && sponsorshipSignals?.load?.text ? (
              <div className="pulse-sa-signal pulse-sa-signal--red">
                <span className="pulse-sa-signal__label">Insight</span>
                {sponsorshipSignals.load.text}
              </div>
            ) : null}
          </div>

          {/* ─── SECTION 3: CHAIN MATRIX ─── */}
          <div className="pulse-sa-card">
            <p className="pulse-sa-card__label">
              {eventActive
                ? 'Support chain'
                : dashboard?.sponsorshipAnalysis?.section3?.cardLabel || 'Section 3 — Sponsorship Chain Matrix'}
            </p>
            <p className="pulse-sa-card__explainer" hidden={eventActive}>
              {dashboard?.sponsorshipAnalysis?.section3?.explainer
                || 'Classifies each manager respondent into one of four sponsorship chain states by crossing whether they are receiving adequate senior sponsorship with whether they have the capacity to sponsor their own team.'}
            </p>
            <div className="pulse-sa-chain-grid">
              {chainMatrixQuadOrder.map((quad) => {
                const item = chainStatusDistribution.find((s) => s.status === quad.status) || { percent: 0 };
                const isMajority = dashboard?.sponsorshipAnalysis?.section3?.majorityState === quad.backendName
                  || (!dashboard?.sponsorshipAnalysis?.section3?.majorityState && item.percent > 0
                    && item.percent === Math.max(...chainStatusDistribution.map((s) => s.percent)));
                return (
                  <article key={quad.status} className={`pulse-sa-chain-tile ${quad.className}${isMajority ? ' pulse-sa-chain-tile--majority' : ''}`}>
                    <p className="pulse-sa-chain-tile__pct">
                      {formatPercent(item.percent)}
                    </p>
                    <p className="pulse-sa-chain-tile__name">{quad.label}</p>
                    <p className="pulse-sa-load-cell__desc">
                      {eventActive ? EVENT_CHAIN_COPY[quad.backendName] : quad.description}
                    </p>
                  </article>
                );
              })}
            </div>
            <div className="pulse-sa-axis" style={{ marginTop: '0.5rem' }}>
              <span>← Low received sponsorship</span>
              <span>High received sponsorship →</span>
            </div>
            {!eventActive && sponsorshipSignals?.chain?.text ? (
              <div className="pulse-sa-signal pulse-sa-signal--orange">
                <span className="pulse-sa-signal__label">Note</span>
                {renderSignalMarkup(sponsorshipSignals.chain.text)}
              </div>
            ) : null}
          </div>

          </div>

          {/* ─── SECTION 4: TEAM-LEVEL SPONSORSHIP CHAIN ─── */}
          {(dashboard?.sponsorshipAnalysis?.section5?.rows?.length > 0) ? (
            <div className="pulse-sa-card">
              <p className="pulse-sa-card__label">
                {eventActive
                  ? `Teams most at risk${eventShowAllChainTeams ? '' : ` · top ${Math.min(EVENT_LIST_LIMIT, eventChainRows.length)} of ${eventChainRows.length}`}`
                  : dashboard.sponsorshipAnalysis.section5.cardLabel || 'Section 4 — Team-Level Sponsorship Chain Breakdown'}
              </p>
              <p className="pulse-sa-card__explainer" hidden={eventActive}>
                {eventActive ? null : dashboard.sponsorshipAnalysis.section5.explainer
                  || 'Maps the sponsorship chain state to each team — distinguishing teams with local failure from those experiencing the broader organisational pattern, and identifying which teams require targeted pre-launch engagement.'}
              </p>
              {eventActive ? (
                <div className="table-wrap">
                  <table className="ets-table event-team-table">
                    <thead>
                      <tr>
                        <th>Team</th>
                        <th className="is-num">Responses</th>
                        <th>Support chain</th>
                        <th>Manager load</th>
                        <th className="is-num">Support received</th>
                        <th className="is-num">Capacity to lead</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownChainRows.map((row) => {
                        const chain = chainMatrixQuadOrder.find(
                          (q) => q.backendName === row.chainState || q.status === row.chainState
                        );
                        const chainTone = {
                          'Chain Functioning': 'good',
                          'Managers Resilient, Under-Supported': 'warn',
                          'Breaking at Manager Level': 'serious',
                          'Sponsorship Failed at Both Levels': 'bad',
                        }[chain?.backendName];
                        const bandTone = { Sustainable: 'good', Stretched: 'warn', 'At Capacity': 'serious', Overloaded: 'bad' }[row.loadBand];
                        const s1 = dashboard?.sponsorshipAnalysis?.section1 || {};
                        // Row averages are per question (1 to 5); the cohort
                        // thresholds are on the four-question total (4 to 20).
                        const subScores = [
                          [row.receivedAvg, (s1.received?.threshold ?? 12) / 4],
                          [row.capacityAvg, (s1.capacity?.threshold ?? 12) / 4],
                        ];
                        return (
                          <tr key={row.managerId}>
                            <td>
                              <div className="event-team-table__name">
                                <span>{row.teamName}</span>
                              </div>
                            </td>
                            <td className="is-num">{row.responses || 0}</td>
                            {row.chainState == null ? (
                              <td colSpan={4} className="event-team-table__withheld">
                                Withheld: fewer than {minSampleSize} staff responses
                              </td>
                            ) : (
                              <>
                                <td>
                                  {chainTone ? (
                                    <span className={`evb evb--${chainTone}`}>{chain.label}</span>
                                  ) : (
                                    <span className="muted">--</span>
                                  )}
                                </td>
                                <td>
                                  {bandTone ? (
                                    <span className={`evb evb--${bandTone}`}>
                                      <i className="evb__dot" aria-hidden="true" />
                                      {row.loadBand}
                                    </span>
                                  ) : (
                                    <span className="event-team-table__muted">Withheld</span>
                                  )}
                                </td>
                                {subScores.map(([value, cut], i) => (
                                  <td key={i} className="is-num">
                                    {Number.isFinite(value) ? (
                                      <span className={`evb evb--${value >= cut ? 'good' : 'bad'}`}>{formatScore(value)}</span>
                                    ) : (
                                      <span className="muted">--</span>
                                    )}
                                  </td>
                                ))}
                              </>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
              <div className="pulse-sa-table-wrap">
                <table className="pulse-sa-matrix">
                  <thead>
                    <tr>
                      <th>Team</th>
                      <th>Responses</th>
                      <th>Chain State</th>
                      <th>Load Band</th>
                      <th>Received Avg</th>
                      <th>Capacity Avg</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownChainRows.map((row) => {
                      // A null chainState means this team fell below the
                      // anonymity floor (see orgRoutes.js teamRows) — name
                      // and response count still show, matching the
                      // Team-Level Breakdown's own suppressed rows, but the
                      // pill/text cells need to read as protected rather
                      // than as a rendering gap: an empty coloured pill
                      // looks broken, not intentional.
                      const suppressed = row.chainState == null;
                      return (
                        <tr key={row.managerId}>
                          <td style={{ textAlign: 'left', fontWeight: 600 }}>{row.teamName}</td>
                          <td>{row.responses || 0}</td>
                          <td>
                            {suppressed ? (
                              <span
                                className="pulse-sa-chain-pill pulse-sa-chain-pill--suppressed"
                                title={`Insufficient data: fewer than ${minSampleSize} respondents, hidden to keep individual responses confidential.`}
                              >
                                Protected
                              </span>
                            ) : (
                              <span className={`pulse-sa-chain-pill ${chainStatePillClass(row.chainState)}`}>
                                {row.chainState}
                              </span>
                            )}
                          </td>
                          <td>
                            {suppressed ? (
                              <span
                                className="pulse-sa-load-text pulse-sa-load-text--suppressed"
                                title={`Insufficient data: fewer than ${minSampleSize} respondents, hidden to keep individual responses confidential.`}
                              >
                                Protected
                              </span>
                            ) : (
                              <span className={`pulse-sa-load-text ${loadBandTextClassName(row.loadBand)}`}>
                                {row.loadBand}
                              </span>
                            )}
                          </td>
                          <td>{formatScore(row.receivedAvg)}</td>
                          <td>{formatScore(row.capacityAvg)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}
              {eventActive ? (
                <p className="ets-note" style={{ marginTop: '0.5rem' }}>
                  {(() => {
                    const s1 = dashboard?.sponsorshipAnalysis?.section1 || {};
                    const r = formatScore((s1.received?.threshold ?? 12) / 4);
                    const c = formatScore((s1.capacity?.threshold ?? 12) / 4);
                    const cut = r === c ? `${r}` : `${r} for support received and ${c} for capacity to lead`;
                    return `Scores are each team's managers' average answer, from 1 to 5: green at or above ${cut}, red below. Results are withheld for teams with fewer than ${minSampleSize} staff responses, to keep answers confidential.`;
                  })()}
                </p>
              ) : null}
              {eventActive && eventChainRows.length > EVENT_LIST_LIMIT ? (
                <div className="event-dash-more">
                  <button type="button" className="btn btn-ghost" onClick={() => setEventShowAllChainTeams((v) => !v)}>
                    {eventShowAllChainTeams
                      ? `Show the ${EVENT_LIST_LIMIT} most at-risk teams`
                      : `View all ${eventChainRows.length} teams`}
                  </button>
                </div>
              ) : null}
              {!eventActive && dashboard.sponsorshipAnalysis.section5.totalRows > dashboard.sponsorshipAnalysis.section5.rows.length ? (
                <p className="pulse-sa-card__explainer" style={{ marginTop: '0.5rem', fontStyle: 'italic' }}>
                  Showing {dashboard.sponsorshipAnalysis.section5.rows.length} of {dashboard.sponsorshipAnalysis.section5.totalRows} teams
                </p>
              ) : null}
              {!eventActive && sponsorshipSignals?.teams?.text ? (
                <div className="pulse-sa-signal pulse-sa-signal--red">
                  <span className="pulse-sa-signal__label">Insight</span>
                  {renderSignalMarkup(sponsorshipSignals.teams.text)}
                </div>
              ) : null}
            </div>
          ) : null}
          </>
          )}
        </section>
      ) : null}

      {showTeamLevelSection ? (
        <section className="pulse-clean-dimensions card">
          <div className="pulse-clean-dimensions__head">
            <p className="pulse-clean-dimensions__eyebrow" hidden={eventActive}>Team-Level Overview</p>
            <h3 className="pulse-clean-dimensions__title">
              {eventActive ? EVENT_HEADINGS.heatmap : 'Employee/Manager Dimension Heatmap'}
            </h3>
            <p className="pulse-clean-dimensions__explainer" hidden={eventActive}>
              The detail behind the dimension scores. Employee and manager responses sit side by side so you can see precisely what is driving a weak result and whether both groups are telling the same story.
            </p>
          </div>

          {/* Review Low item: below the floor the Emp/Mgr cells were blank
              with no explanation. */}
          {dashboard?.dimensionsSampleSizeMet === false ? (
            <p className="pulse-sa-card__explainer" role="note" style={{ marginTop: 0 }}>
              {(() => {
                const employeesWithheld = dashboard?.employeeDimensionsSampleSizeMet === false;
                const managersWithheld = dashboard?.managerDimensionsSampleSizeMet === false;
                const employeeCount = kpis.completedEmployees ?? 0;
                const managerCount = kpis.completedManagers ?? 0;
                const managerWord = Number(managerCount) === 1 ? 'manager' : 'managers';
                const employeeWord = Number(employeeCount) === 1 ? 'employee' : 'employees';
                if (employeesWithheld && managersWithheld) {
                  return `Dimension scores are withheld to keep individual responses confidential. Each group's scores appear once at least ${minSampleSize} of that group have responded (currently ${employeeCount} ${employeeWord} and ${managerCount} ${managerWord}).`;
                }
                if (managersWithheld) {
                  return `Manager scores and gaps are withheld to keep individual responses confidential. They appear once at least ${minSampleSize} managers have responded (currently ${managerCount}).`;
                }
                return `Employee scores and gaps are withheld to keep individual responses confidential. They appear once at least ${minSampleSize} employees have responded (currently ${employeeCount}).`;
              })()}
            </p>
          ) : null}
          {dimensionHeatmapRows.length === 0 ? (
            <p className="muted">No dimension data available yet.</p>
          ) : eventActive ? (
            <div className="table-wrap">
              <table className="ets-table event-theme-table">
                <thead>
                  <tr>
                    <th />
                    <th>Staff theme</th>
                    <th className="is-num">Staff</th>
                    <th>What managers were asked about</th>
                    <th className="is-num">Managers</th>
                    <th className="is-num" title="Managers' score minus staff score">Gap</th>
                  </tr>
                </thead>
                <tbody>
                  {dimensionHeatmapRows.map((row) => {
                    const gap = Number.isFinite(row.employee.avg) && Number.isFinite(row.manager.avg)
                      ? row.manager.avg - row.employee.avg
                      : null;
                    const gapTone = !row.comparable || gap == null
                      ? 'none'
                      : row.perceptionGapFlagged
                        ? 'bad'
                        : Math.abs(gap) >= 0.5
                          ? 'warn'
                          : 'neutral';
                    return (
                      <tr key={row.id}>
                        <td className="event-theme-table__id">{row.id}</td>
                        <td>{row.employeeLabel}</td>
                        <td className="is-num">
                          <span className={`pulse-clean-dimensions__heat pulse-clean-dimensions__heat--${heatTone(row.employee.avg)}`}>
                            {Number.isFinite(row.employee.avg) ? row.employee.avg.toFixed(1) : '--'}
                          </span>
                        </td>
                        <td className="event-theme-table__mgr">{row.managerLabel}</td>
                        <td className="is-num">
                          <span className={`pulse-clean-dimensions__heat pulse-clean-dimensions__heat--${heatTone(row.manager.avg)}`}>
                            {Number.isFinite(row.manager.avg) ? row.manager.avg.toFixed(1) : '--'}
                          </span>
                        </td>
                        <td className="is-num">
                          {row.comparable ? (
                            gap == null ? (
                              <span className="muted">--</span>
                            ) : (
                              <span className={`evb evb--${gapTone}`} title={row.perceptionGapFlagged ? 'Large gap' : undefined}>
                                {formatSignedGap(gap)}
                              </span>
                            )
                          ) : (
                            <span className="event-theme-table__nocompare">Different questions</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="ets-note" style={{ marginTop: '0.5rem' }}>
                Each theme asks staff and managers about the same area from their own side. Gap is the managers&apos; score
                minus staff&apos;s: a positive gap means managers see it more positively than their staff. Red marks a gap of
                1.5 or more. Themes 1C and 2C ask different questions, so they are not compared.
              </p>
            </div>
          ) : (
            <div className="pulse-clean-dimensions__columns">
              {dimensionHeatmapColumns.map((columnRows, columnIndex) => (
                <div className="table-wrap pulse-clean-dimensions__column" key={columnIndex}>
                  <table className="pulse-clean-dimensions__table pulse-clean-dimensions__table--split">
                    <colgroup>
                      <col className="pulse-clean-dimensions__col-id" />
                      <col className="pulse-clean-dimensions__col-construct" />
                      <col className="pulse-clean-dimensions__col-score" />
                      <col className="pulse-clean-dimensions__col-score" />
                      <col className="pulse-clean-dimensions__col-gap" />
                      <col className="pulse-clean-dimensions__col-dim-avg" />
                    </colgroup>
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>Question / Construct</th>
                        <th>{eventActive ? 'Staff' : 'Emp'}</th>
                        <th>Mgr</th>
                        <th title="Manager score minus employee score. Positive: managers rate it higher than employees.">
                          Gap (Mgr&minus;Emp)
                        </th>
                        <th>Dim avg</th>
                      </tr>
                    </thead>
                    <tbody>
                      {columnRows.map(renderDimensionGroup)}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          )}
          {dashboard?.perceptionGapAnalysis?.text
            && dashboard.perceptionGapAnalysis.sampleSizeMet
            && dashboard.perceptionGapAnalysis.flaggedCount > 0 ? (
              <div className="pulse-clean-dimensions__analysis" role="note" aria-label="AI perception gap analysis">
                <div className="pulse-clean-dimensions__analysis-header">
                  <span className="pulse-clean-dimensions__analysis-label">AI · Perception Gap Analysis</span>
                  <span className="pulse-clean-dimensions__analysis-meta">
                    {dashboard.perceptionGapAnalysis.flaggedCount} flagged at {PERCEPTION_GAP_THRESHOLD.toFixed(1)}+ pts
                    {dashboard.perceptionGapAnalysis.source === 'fallback' ? ' · deterministic summary' : ''}
                  </span>
                </div>
                <p className="pulse-clean-dimensions__analysis-text">
                  {dashboard.perceptionGapAnalysis.text}
                </p>
              </div>
            ) : null}
        </section>
      ) : null}

      {showTeamLevelSection ? (
        <section className="pulse-clean-groups card">
        <div className="pulse-clean-groups__head">
          <h3 className={eventActive ? 'pulse-clean-dimensions__title' : undefined} style={{ margin: 0 }}>
            {eventActive ? EVENT_HEADINGS.teams : 'Team-Level Breakdown'}
          </h3>
          {eventActive ? null : (
            <p className="pulse-clean-groups__meta">
              {groupLevelLabels.length > 0 ? groupLevelLabels.join(' > ') : 'Group hierarchy'}
            </p>
          )}
        </div>
        {eventActive ? (
          <div className="table-wrap" style={{ marginTop: '0.4rem' }}>
            <table className="ets-table event-team-table">
              <thead>
                <tr>
                  <th>{groupLevelLabels.length > 0 ? groupLevelLabels.join(' › ') : 'Group'}</th>
                  <th className="is-num">Responses</th>
                  <th className="is-num">Adoption</th>
                  <th className="is-num">Sponsorship</th>
                  <th>Manager load</th>
                  <th>Quadrant</th>
                </tr>
              </thead>
              <tbody>
                {shownGroupedRows.map((row) => {
                  const withheld = !Number.isFinite(row.adoption) && !Number.isFinite(row.sponsorship);
                  const band = ['Sustainable', 'Stretched', 'At Capacity', 'Overloaded'].includes(row.loadBand) ? row.loadBand : null;
                  const bandTone = { Sustainable: 'good', Stretched: 'warn', 'At Capacity': 'serious', Overloaded: 'bad' }[band];
                  const qTone = { Optimal: 'good', 'Capable but Wary': 'warn', 'Motivated but Lost': 'serious', 'High Risk': 'bad' }[row.quadrant];
                  return (
                    <tr key={row.key}>
                      <td>
                        <div className="event-team-table__name" style={{ paddingLeft: `${row.depth * 1.1}rem` }}>
                          {row.hasChildren ? (
                            <button
                              type="button"
                              className="pulse-clean-groups__toggle"
                              onClick={() => toggleGroupRow(row.key)}
                              aria-expanded={Boolean(expandedGroupKeys[row.key])}
                              aria-label={`${expandedGroupKeys[row.key] ? 'Collapse' : 'Expand'} ${row.name}`}
                            >
                              <span className={`pulse-clean-groups__chevron${expandedGroupKeys[row.key] ? ' is-open' : ''}`} aria-hidden="true">
                                {'>'}
                              </span>
                              <span>{row.name}</span>
                            </button>
                          ) : (
                            <span>{row.name}</span>
                          )}
                        </div>
                      </td>
                      <td className="is-num">{row.responses || 0}</td>
                      {withheld ? (
                        <td colSpan={4} className="event-team-table__withheld">
                          Withheld: fewer than {minSampleSize} staff responses
                        </td>
                      ) : (
                        <>
                          {[row.adoption, row.sponsorship].map((value, i) => (
                            <td key={i} className="is-num">
                              {Number.isFinite(value) ? (
                                <span className={`evb evb--${value >= threshold ? 'good' : 'bad'}`}>{formatScore(value)}</span>
                              ) : (
                                <span className="muted">--</span>
                              )}
                            </td>
                          ))}
                          <td>
                            {band ? (
                              <span className={`evb evb--${bandTone}`}>
                                <i className="evb__dot" aria-hidden="true" />
                                {band}
                              </span>
                            ) : (
                              <span className="event-team-table__muted">Withheld</span>
                            )}
                          </td>
                          <td>
                            {qTone ? <span className={`evb evb--${qTone}`}>{row.quadrant}</span> : <span className="muted">--</span>}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
        <div className="table-wrap" style={{ marginTop: '0.6rem' }}>
            <table className="pulse-clean-groups__table">
              <thead>
                <tr>
                  <th>Group</th>
                  <th>Responses</th>
                  <th>Adoption</th>
                  <th>Sponsorship</th>
                  <th>Manager Load</th>
                  <th>Quadrant</th>
                  <th>Trend</th>
                </tr>
              </thead>
              <tbody>
                {shownGroupedRows.map((row) => (
                  <tr key={row.key}>
                    <td className="pulse-clean-groups__name">
                      <div className="pulse-clean-groups__name-content" style={{ paddingLeft: `${row.depth * 1.1}rem` }}>
                        {row.hasChildren ? (
                          <button
                            type="button"
                            className="pulse-clean-groups__toggle"
                            onClick={() => toggleGroupRow(row.key)}
                            aria-expanded={Boolean(expandedGroupKeys[row.key])}
                            aria-label={`${expandedGroupKeys[row.key] ? 'Collapse' : 'Expand'} ${row.name}`}
                          >
                            <span
                              className={`pulse-clean-groups__chevron${expandedGroupKeys[row.key] ? ' is-open' : ''}`}
                              aria-hidden="true"
                            >
                              {'>'}
                            </span>
                            <span>{row.name}</span>
                          </button>
                        ) : (
                          <span className="pulse-clean-groups__leaf">{`${row.depth > 0 ? '- ' : ''}${row.name}`}</span>
                        )}
                      </div>
                    </td>
                    <td>{row.responses || 0}</td>
                    <td>
                      <span className={`pulse-clean-groups__chip pulse-clean-groups__chip--${scoreTone(row.adoption, threshold)}`}>
                        {formatScore(row.adoption)}
                      </span>
                    </td>
                    <td>
                      <span className={`pulse-clean-groups__chip pulse-clean-groups__chip--${scoreTone(row.sponsorship, threshold)}`}>
                        {formatScore(row.sponsorship)}
                      </span>
                    </td>
                    <td>
                      {(() => {
                        const bandKey = ['Sustainable', 'Stretched', 'At Capacity', 'Overloaded'].includes(row.loadBand)
                          ? loadBandClassName(row.loadBand)
                          : 'unknown';
                        return (
                          <span className={`pulse-clean-groups__band pulse-clean-groups__band--${bandKey}`}>
                            {row.loadBand || '--'}
                          </span>
                        );
                      })()}
                    </td>
                    <td>
                      {(() => {
                        const isKnownQuadrant = ['Optimal', 'Motivated but Lost', 'Capable but Wary', 'High Risk'].includes(row.quadrant);
                        const tone = isKnownQuadrant ? quadrantTone(row.quadrant) : 'unknown';
                        return (
                          <span className={`pulse-clean-groups__quadrant pulse-clean-groups__quadrant--${tone}`}>
                            {row.quadrant || '--'}
                          </span>
                        );
                      })()}
                    </td>
                    <td>
                      <div className="pulse-clean-groups__spark">
                        {(row.trend || []).map((value, idx) => {
                          const tone = scoreTone(value, threshold);
                          return (
                            <span
                              key={`${row.key}-spark-${idx}`}
                              className={`pulse-clean-groups__spark-bar pulse-clean-groups__spark-bar--${tone}`}
                              style={{ height: `${Math.max(3, Math.min(18, ((value || 0) / 40) * 18))}px` }}
                            />
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                ))}
                {groupedTeamRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="muted">
                      No grouped team data available yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}
        {eventGroupedRows && eventGroupedRows.totalGroups > EVENT_LIST_LIMIT ? (
          <div className="event-dash-more">
            <button type="button" className="btn btn-ghost" onClick={() => setEventShowAllTeams((v) => !v)}>
              {eventShowAllTeams
                ? `Show the ${EVENT_LIST_LIMIT} most at-risk groups`
                : `View all ${eventGroupedRows.totalGroups} groups`}
            </button>
          </div>
        ) : null}
        {groupedTeamRows.length > 0 && eventActive ? (
          <p className="ets-note" style={{ marginTop: '0.5rem' }}>
            Scores are green at or above {threshold} and red below. Results are withheld for groups with fewer than{' '}
            {minSampleSize} staff responses, and manager load until at least {minSampleSize} managers have responded, to
            keep answers confidential.
          </p>
        ) : null}
        {groupedTeamRows.length > 0 && !eventActive ? (
          <p className="muted" style={{ marginTop: '0.5rem', marginBottom: 0 }}>
            &ldquo;--&rdquo; means withheld to keep individual responses confidential: a group&apos;s
            scores need at least {minSampleSize} responses, and manager load needs at least{' '}
            {minSampleSize} managers.
          </p>
        ) : null}
        </section>
      ) : null}

      {showReportsSection ? (
        <section className="card">
          <h3 style={{ margin: '0 0 0.75rem' }}>Available Reports</h3>
          <ReportDownloads
            organization={org}
            lockedStages={reportLockedStages}
            onGenerated={loadReports}
          />
          <h3 style={{ margin: '1.75rem 0 0' }}>Past Reports</h3>
          {reportsError ? <p className="error" style={{ marginTop: '1rem' }}>{reportsError}</p> : null}
          {reportsLoading ? <p className="muted" style={{ marginTop: '1rem' }}>Loading reports...</p> : null}
          {!reportsLoading && reports.length === 0 ? (
            <p className="muted" style={{ marginTop: '1rem' }}>No reports generated yet.</p>
          ) : null}
          {!reportsLoading && reports.length > 0 ? (
            <div className="table-wrap" style={{ marginTop: '1rem' }}>
              <table className="admin-table platform-client-dashboard__tasks-table">
                <thead>
                  <tr>
                    <th scope="col">Generated</th>
                    <th scope="col">Stage</th>
                    <th scope="col">Format</th>
                    <th scope="col">Responses</th>
                    <th scope="col">Generated by</th>
                    <th scope="col">Expires</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {reports.map((report) => (
                    <tr key={report.id}>
                      <td className="muted">
                        {new Date(report.generated_at).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                      </td>
                      <td>{formatReportStage(report.stage)}</td>
                      <td className="pulse-prototype-mono">{String(report.format || '').toUpperCase()}</td>
                      <td>{report.response_count || 0}</td>
                      <td className="muted">{formatReportAuthor(report.generated_by)}</td>
                      <td className="muted">
                        {new Date(report.expires_at).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => downloadPastReport(report)}
                          disabled={report.status !== 'complete'}
                        >
                          Download
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : null}

    </div>
  );
}
