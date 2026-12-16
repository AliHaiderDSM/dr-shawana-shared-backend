import { env } from './env';

export type RegionCode = 'pk' | 'us';

export interface RegionSettings {
  code: RegionCode;
  country: string;
  currency: string;
  locale: string;
  timeZone: string;
  phoneCountryCode: string;
  phoneExample: string;
  clinic: boolean;
  onlineDeliveryCharge: string;
  discountApproval: boolean;
  directOnlineSales: boolean;
}

const REGIONS: Record<RegionCode, RegionSettings> = {
  pk: {
    code: 'pk',
    country: 'Pakistan',
    currency: 'PKR',
    locale: 'en-PK',
    timeZone: 'Asia/Karachi',
    phoneCountryCode: '92',
    phoneExample: '923001234567',
    clinic: true,
    onlineDeliveryCharge: '0.00',
    discountApproval: true,
    directOnlineSales: false,
  },
  us: {
    code: 'us',
    country: 'United States',
    currency: 'USD',
    locale: 'en-US',
    timeZone: 'America/New_York',
    phoneCountryCode: '1',
    phoneExample: '12125551234',
    clinic: false,
    onlineDeliveryCharge: '12.00',
    discountApproval: false,
    directOnlineSales: true,
  },
};

export const region: RegionSettings = {
  ...REGIONS[env.REGION],
  ...(env.TIME_ZONE ? { timeZone: env.TIME_ZONE } : {}),
};
