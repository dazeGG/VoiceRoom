import { DesktopAdoptionReport } from '@voiceroom/shared/contracts/desktop-telemetry';
import {
  AcquisitionReport,
  MetricsReport,
  PeoplePage,
  PersonDetail,
  type MetricsRange,
  type PeopleQuery
} from '@voiceroom/shared/contracts/metrics';
import { api, search } from './client.ts';

export const fetchMetrics = (query: MetricsRange) =>
  api.get(`/api/admin/metrics${search(query)}`, MetricsReport, 'Не удалось загрузить продуктовые метрики');
export const fetchAcquisition = (query: MetricsRange) =>
  api.get(`/api/admin/metrics/acquisition${search(query)}`, AcquisitionReport, 'Статистика сайта недоступна');
export const fetchDesktopAdoption = (query: MetricsRange) =>
  api.get(`/api/admin/metrics/desktop${search(query)}`, DesktopAdoptionReport, 'Статистика Desktop недоступна');

export const fetchPeople = (query: PeopleQuery) =>
  api.get(`/api/admin/people${search(query)}`, PeoplePage, 'Не удалось загрузить список людей');

export const fetchPerson = (ref: string) =>
  api.get(`/api/admin/people/${encodeURIComponent(ref)}`, PersonDetail, 'Не удалось загрузить сведения о человеке');
