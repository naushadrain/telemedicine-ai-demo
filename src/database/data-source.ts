import 'reflect-metadata';
import {
  databaseOptions,
  PostgresDataSource,
} from './config/database.config.js';

// The ESM CLI runs against the same compiled entities as the application.
export default new PostgresDataSource({
  ...databaseOptions(),
  migrations: [`${import.meta.dirname.replaceAll('\\', '/')}/migrations/*.js`],
});
