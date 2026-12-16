import path from 'node:path';
import { readJSONSync } from 'fs-extra';
import { ClientOptions } from '@elastic/elasticsearch';
import { scraperPeriod } from 'nusmods-academic-calendar';

export type Config = Readonly<{
  acadApiKey: string;
  acadAppKey: string;
  // Current academic year in the format YYYY/YYYY
  academicYear: string;
  // The number of concurrent requests allowed by the API
  // Any additional requests will be queued
  apiConcurrency: number;
  appKey: string;
  // Base URL for all API requests
  baseUrl: string;

  courseApiKey: string;

  // Root folder for data
  dataPath: string;

  // Config to connect to elasticsearch
  elasticConfig?: ClientOptions;

  // When set, source Special Term I and II data from this AY instead of academicYear.
  // When null, auto-detects the overlap window after AY migration.
  specialTermAcademicYear: string | null;

  studentKey: string;

  ttApiKey: string;
}>;

const env = readJSONSync(path.join(__dirname, '../env.json'));

if (!env.baseUrl || !env.ttApiKey || !env.courseApiKey || !env.acadApiKey || !env.acadAppKey) {
  throw new Error(
    'env.json is not configured correctly. Please check that baseUrl, ttApiKey, courseApiKey, acadApiKey and acadAppKey are provided',
  );
}

// Add a trailing slash behind the base URL because otherwise the URL class will
// replace the last segment of the URL with the relative part
const addTrailingSlash = (url: string) => (url.endsWith('/') ? url : `${url}/`);

const config: Config = {
  // From env
  acadApiKey: env.acadApiKey,
  acadAppKey: env.acadAppKey,
  apiConcurrency: env.apiConcurrency || 5,
  appKey: env.appKey,
  baseUrl: addTrailingSlash(env.baseUrl),
  courseApiKey: env.courseApiKey,
  elasticConfig: env.elasticConfig,
  studentKey: env.studentKey,
  ttApiKey: env.ttApiKey,

  // Other config
  academicYear: scraperPeriod.academicYear,
  dataPath: path.resolve(__dirname, '../../data'),
  specialTermAcademicYear: env.specialTermAcademicYear ?? null,
};

export default config;
