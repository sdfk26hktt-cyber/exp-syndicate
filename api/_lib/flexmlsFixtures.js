/**
 * Synthetic, credential-free test fixtures for the isolated FlexMLS MCP adapter.
 * Used exclusively in unit tests and local fixture mode (never enabled by default).
 */

export const FALLBACK_LISTING_PLACEHOLDER_SVG =
  "data:image/svg+xml;charset=UTF-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='800' height='520' viewBox='0 0 800 520'%3E%3Cdefs%3E%3ClinearGradient id='bg' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0%25' stop-color='%230C0F24'/%3E%3Cstop offset='100%25' stop-color='%231e3a5f'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='800' height='520' fill='url(%23bg)'/%3E%3Cg fill='none' stroke='%23506CAA' stroke-width='8' stroke-linecap='round' stroke-linejoin='round' transform='translate(320, 165)'%3E%3Cpath d='M15 72L80 18L145 72'/%3E%3Cpath d='M32 60V132H128V60'/%3E%3Crect x='64' y='90' width='32' height='42'/%3E%3C/g%3E%3Ctext x='400' y='355' text-anchor='middle' fill='%23D3DAE9' font-family='system-ui, sans-serif' font-size='22' font-weight='600'%3EPhoto Coming Soon%3C/text%3E%3Ctext x='400' y='386' text-anchor='middle' fill='%238da2c9' font-family='system-ui, sans-serif' font-size='15'%3EMLS Property Media Not Yet Uploaded%3C/text%3E%3C/svg%3E";

export const FAKE_FLEXMLS_MCP_TOOLS = [
  {
    name: 'search_listings',
    description: 'Read-only search for MLS property listings accessible to the signed-in Flexmls member.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        city: { type: 'string' },
        state: { type: 'string' },
        limit: { type: 'integer' }
      }
    }
  },
  {
    name: 'get_listing_details',
    description: 'Read-only lookup for a single MLS listing and its media gallery.',
    inputSchema: {
      type: 'object',
      properties: {
        listing_id: { type: 'string' }
      },
      required: ['listing_id']
    }
  }
];

export const FAKE_FUB_ACTIVE_DEALS = [
  {
    id: 99001,
    pipelineName: 'Sisu Sellers',
    status: 'Active',
    stageName: 'MLS Live Listings',
    name: '7420 Desert Crest Way',
    customAddressLine1: '7420 Desert Crest Way',
    customCity: 'El Paso',
    customState: 'TX',
    customPostalCode: '79912',
    price: 489000,
    customLockboxSerialNumber: 'FX-TEST-1001',
    users: [{ name: 'Syndicate Listing Agent', email: 'agent1@example.test' }],
    people: [{ id: 88001, name: 'Test Seller One' }]
  },
  {
    id: 99002,
    pipelineName: 'Sisu Sellers',
    status: 'Active',
    stageName: 'Active Listing',
    name: '1180 Horizon Vista Pl',
    customAddressLine1: '1180 Horizon Vista Pl',
    customCity: 'Horizon City',
    customState: 'TX',
    customPostalCode: '79928',
    price: 319500,
    customLockboxSerialNumber: 'FX-TEST-1002',
    users: [{ name: 'Syndicate Listing Agent', email: 'agent2@example.test' }],
    people: [{ id: 88002, name: 'Test Seller Two' }]
  },
  {
    id: 99003,
    pipelineName: 'Sellers',
    status: 'Active',
    stageName: 'MLS Live Listings',
    name: '405 Franklin Ridge Unit B',
    customAddressLine1: '405 Franklin Ridge Unit B',
    customCity: 'El Paso',
    customState: 'TX',
    customPostalCode: '79902',
    price: 264000,
    users: [{ name: 'Syndicate Listing Agent', email: 'agent3@example.test' }],
    people: [{ id: 88003, name: 'Test Seller Three' }]
  }
];

export function buildFakeFlexmlsToolPayload({ memberLabel = 'Test Member' } = {}) {
  return {
    jsonrpc: '2.0',
    id: 'fixture-req-1',
    result: {
      structuredContent: {
        source_mls: 'Synthetic Test MLS (FlexMLS Fixture)',
        member_context: memberLabel,
        disclaimer:
          'Fixture MLS data for local UI/integration testing only. Information deemed reliable but not guaranteed.',
        listings: [
          {
            ListingKey: '202612140001',
            ListingId: 'FX-100201',
            StandardStatus: 'Active',
            MlsStatus: 'Active',
            PropertyType: 'Residential',
            PropertySubType: 'Single Family Residence',
            ListPrice: 489000,
            BedroomsTotal: 4,
            BathroomsFull: 3,
            BathroomsHalf: 1,
            BathroomsTotalDecimal: 3.5,
            BuildingAreaTotal: 2780,
            LotSizeAcres: 0.21,
            LotSizeSquareFeet: 9148,
            StreetNumber: '7420',
            StreetName: 'Desert Crest',
            StreetSuffix: 'Way',
            City: 'El Paso',
            StateOrProvince: 'TX',
            PostalCode: '79912',
            SubdivisionName: 'Coronado Foothills Estates',
            Latitude: 31.8452,
            Longitude: -106.5489,
            DaysOnMarket: 11,
            YearBuilt: 2021,
            AssociationFee: 45,
            AssociationFeeFrequency: 'Monthly',
            PublicRemarks:
              'Light-filled Westside single-family residence featuring mountain views, chef kitchen with quartz waterfall island, refrigerated air, and covered patio.',
            InteriorFeatures: [
              'Quartz Countertops',
              'Walk-In Pantry',
              'Refrigerated Air',
              'High Ceilings',
              'Primary Suite Downstairs'
            ],
            ExteriorFeatures: [
              'Covered Patio',
              'Outdoor Kitchen Prep',
              'Mountain Views',
              'Walled Backyard'
            ],
            ListAgentFullName: 'Syndicate Listing Agent',
            ListAgentMlsId: 'TEST-AGT-01',
            ListOfficeName: 'eXp Realty LLC (Fixture)',
            ListOfficeMlsId: 'TEST-OFF-01',
            OpenHouses: [
              {
                OpenHouseKey: 'OH-FX-100201-SAT',
                ListingId: 'FX-100201',
                OpenHouseDate: '2026-12-19',
                OpenHouseStartTime: '13:00',
                OpenHouseEndTime: '15:00',
                OpenHouseStatus: 'Active',
                ShowingAgentFullName: 'Syndicate Listing Agent'
              }
            ],
            Media: [
              {
                Order: 1,
                Primary: true,
                MediaURL:
                  'https://images.unsplash.com/photo-1600596542815-ffad4c1539a9?auto=format&fit=crop&w=1200&q=80',
                ShortDescription: 'Front elevation at dusk'
              },
              {
                Order: 2,
                Primary: false,
                MediaURL:
                  'https://images.unsplash.com/photo-1600585154340-be6161a56a0c?auto=format&fit=crop&w=1200&q=80',
                ShortDescription: 'Open-concept living and kitchen area'
              },
              {
                Order: 3,
                Primary: false,
                MediaURL:
                  'https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1200&q=80',
                ShortDescription: 'Covered patio and backyard mountain view'
              }
            ]
          },
          {
            ListingKey: '202612140002',
            ListingId: 'FX-100202',
            StandardStatus: 'Active',
            MlsStatus: 'Active',
            PropertyType: 'Residential',
            PropertySubType: 'Single Family Residence',
            ListPrice: 319500,
            BedroomsTotal: 3,
            BathroomsFull: 2,
            BathroomsHalf: 0,
            BathroomsTotalDecimal: 2,
            BuildingAreaTotal: 1945,
            LotSizeSquareFeet: 6850,
            UnparsedAddress: '1180 Horizon Vista Pl, Horizon City, TX 79928',
            City: 'Horizon City',
            StateOrProvince: 'TX',
            PostalCode: '79928',
            SubdivisionName: 'Horizon Golf Terrace',
            Latitude: 31.6891,
            Longitude: -106.1974,
            DaysOnMarket: 24,
            YearBuilt: 2023,
            AssociationFee: 0,
            PublicRemarks:
              'Move-in-ready Horizon City home near Eastlake corridor with open family room, stainless steel appliances, and low-maintenance turf landscaping.',
            InteriorFeatures: ['Granite Counters', 'Smart Thermostat', 'Ceramic Tile Flooring'],
            ExteriorFeatures: ['Turf Landscaping', '2-Car Garage', 'Covered Porch'],
            ListAgentFullName: 'Syndicate Listing Agent',
            ListAgentMlsId: 'TEST-AGT-02',
            ListOfficeName: 'eXp Realty LLC (Fixture)',
            ListOfficeMlsId: 'TEST-OFF-01',
            OpenHouses: [
              {
                OpenHouseKey: 'OH-FX-100202-SAT',
                ListingId: 'FX-100202',
                OpenHouseDate: '2026-12-19',
                OpenHouseStartTime: '12:00',
                OpenHouseEndTime: '14:00',
                OpenHouseStatus: 'Active',
                ShowingAgentFullName: 'Syndicate Listing Agent'
              }
            ],
            Media: [
              {
                Order: 1,
                Primary: true,
                MediaURL:
                  'https://images.unsplash.com/photo-1580587771525-78b9dba3b914?auto=format&fit=crop&w=1200&q=80',
                ShortDescription: 'Exterior curb appeal'
              },
              {
                Order: 2,
                Primary: false,
                MediaURL:
                  'https://images.unsplash.com/photo-1512917774080-9991f1c4c750?auto=format&fit=crop&w=1200&q=80',
                ShortDescription: 'Rear patio view'
              }
            ]
          },
          {
            ListingKey: '202612140003',
            ListingId: 'FX-100203',
            StandardStatus: 'Active',
            MlsStatus: 'Active',
            PropertyType: 'Residential',
            PropertySubType: 'Condominium',
            ListPrice: 264000,
            BedroomsTotal: 2,
            BathroomsFull: 2,
            BathroomsHalf: 0,
            BathroomsTotalDecimal: 2,
            BuildingAreaTotal: 1410,
            StreetNumber: '405',
            StreetName: 'Franklin Ridge',
            UnitNumber: 'Unit B',
            City: 'El Paso',
            StateOrProvince: 'TX',
            PostalCode: '79902',
            SubdivisionName: 'Rim View Condominiums',
            Latitude: 31.7785,
            Longitude: -106.4981,
            DaysOnMarket: 4,
            YearBuilt: 2018,
            AssociationFee: 195,
            AssociationFeeFrequency: 'Monthly',
            PublicRemarks:
              'Modern central condo with zero uploaded MLS photos in this fixture to verify clean placeholder fallback rendering.',
            InteriorFeatures: ['Elevator Access', 'Balcony', 'In-Unit Laundry'],
            ExteriorFeatures: ['Gated Entry', 'Assigned Covered Parking'],
            ListAgentFullName: 'Syndicate Listing Agent',
            ListAgentMlsId: 'TEST-AGT-03',
            ListOfficeName: 'eXp Realty LLC (Fixture)',
            ListOfficeMlsId: 'TEST-OFF-01',
            OpenHouses: [],
            Media: []
          },
          {
            ListingKey: '202612140004',
            ListingId: 'FX-999999',
            StandardStatus: 'Active',
            MlsStatus: 'Active',
            PropertyType: 'Residential',
            PropertySubType: 'Single Family Residence',
            ListPrice: 610000,
            BedroomsTotal: 5,
            BathroomsFull: 4,
            BuildingAreaTotal: 3400,
            StreetNumber: '888',
            StreetName: 'Unmatched Outside Brokerage',
            StreetSuffix: 'Ln',
            City: 'El Paso',
            StateOrProvince: 'TX',
            PostalCode: '79912',
            ListAgentFullName: 'Outside Broker Agent',
            ListOfficeName: 'Other Brokerage LLC',
            Media: []
          }
        ]
      }
    }
  };
}
