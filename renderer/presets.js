// Frequency presets (dial frequency in MHz, mode). Edit freely.
window.FTR_PRESETS = [
  { group: 'Time & frequency standards', items: [
    ['WWV 2.5 MHz', 2.5, 'AM'], ['WWV 5 MHz', 5.0, 'AM'], ['WWV 10 MHz', 10.0, 'AM'],
    ['WWV 15 MHz', 15.0, 'AM'], ['WWV 20 MHz', 20.0, 'AM'], ['WWV 25 MHz', 25.0, 'AM'],
    ['CHU 3.330 MHz', 3.330, 'USB'], ['CHU 7.850 MHz', 7.850, 'USB'], ['CHU 14.670 MHz', 14.670, 'USB'],
  ]},
  { group: 'FT8', items: [
    ['160m FT8', 1.840, 'DIGU'], ['80m FT8', 3.573, 'DIGU'], ['60m FT8', 5.357, 'DIGU'], ['40m FT8', 7.074, 'DIGU'],
    ['30m FT8', 10.136, 'DIGU'], ['20m FT8', 14.074, 'DIGU'], ['17m FT8', 18.100, 'DIGU'], ['15m FT8', 21.074, 'DIGU'],
    ['12m FT8', 24.915, 'DIGU'], ['10m FT8', 28.074, 'DIGU'], ['6m FT8', 50.313, 'DIGU'],
  ]},
  { group: 'FT4', items: [
    ['80m FT4', 3.575, 'DIGU'], ['40m FT4', 7.0475, 'DIGU'], ['30m FT4', 10.140, 'DIGU'], ['20m FT4', 14.080, 'DIGU'],
    ['17m FT4', 18.104, 'DIGU'], ['15m FT4', 21.140, 'DIGU'], ['12m FT4', 24.919, 'DIGU'], ['10m FT4', 28.180, 'DIGU'], ['6m FT4', 50.318, 'DIGU'],
  ]},
  { group: 'WSPR', items: [
    ['160m WSPR', 1.8366, 'DIGU'], ['80m WSPR', 3.5686, 'DIGU'], ['60m WSPR', 5.2872, 'DIGU'], ['40m WSPR', 7.0386, 'DIGU'],
    ['30m WSPR', 10.1387, 'DIGU'], ['20m WSPR', 14.0956, 'DIGU'], ['17m WSPR', 18.1046, 'DIGU'], ['15m WSPR', 21.0946, 'DIGU'],
    ['12m WSPR', 24.9246, 'DIGU'], ['10m WSPR', 28.1246, 'DIGU'], ['6m WSPR', 50.293, 'DIGU'],
  ]},
  { group: 'FreeDV (common calling)', items: [
    ['40m FreeDV', 7.177, 'FDVL'], ['20m FreeDV', 14.236, 'FDVU'],
  ]},
];
