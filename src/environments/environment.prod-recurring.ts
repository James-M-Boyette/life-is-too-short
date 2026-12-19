import { environment as productionEnvironment } from './environment.prod';

export const environment = {
    ...productionEnvironment,
    recurrenceReadEnabled: true as const,
    recurrenceProductionOptIn: true as const,
};
