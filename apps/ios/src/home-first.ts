import { discoveryFilter } from '@plyr/next-core/hidden-tags';
import { api } from './api-client';
import { askEarly, askOnce } from './asked-early';
import { HOME_PAGE_SIZE, parseSelectedTags, selectedTagsKey, type ChartPeriod } from './home-state';
import { accountPreferencesHere, devicePreferences } from './saved-preferences';
import { readLocal, returningDid } from './storage';

export const CHART_PERIOD: ChartPeriod = 'month', CHART_SIZE = 10;

const latest = (tagKey: string, hiddenKey: string, cursor?: string) =>
  api.tracks({ limit: HOME_PAGE_SIZE, cursor, tag: parseSelectedTags(tagKey), hidden_tag: discoveryFilter(JSON.parse(hiddenKey)) });
const latestKey = (tagKey: string, hiddenKey: string) => `latest ${tagKey} ${hiddenKey}`;
const chartKey = (period: ChartPeriod, limit: number) => `chart ${period} ${limit}`;

export function loadLatest(tagKey: string, hiddenKey: string, cursor?: string) {
  const load = () => latest(tagKey, hiddenKey, cursor);
  return cursor ? load() : askOnce(latestKey(tagKey, hiddenKey), load);
}

export function loadChart(period: ChartPeriod, limit: number) {
  return askOnce(chartKey(period, limit), () => api.chart(period, limit));
}

// home's two lists are asked for as the app's code loads, not once home has drawn: index.js imports this first
const did = returningDid();
const tagKey = JSON.stringify(parseSelectedTags(readLocal(selectedTagsKey(did))));
const hiddenKey = JSON.stringify((did ? accountPreferencesHere(did).preferences : devicePreferences()).hiddenTags);
askEarly(latestKey(tagKey, hiddenKey), latest(tagKey, hiddenKey));
askEarly(chartKey(CHART_PERIOD, CHART_SIZE), api.chart(CHART_PERIOD, CHART_SIZE));
