// The relays that pass encrypted messages between phones. The app connects to
// all of them at once, so a game keeps working while at least one is up.
// To use your own, list any MQTT 5 broker that accepts secure WebSockets.
export const RELAYS = [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://broker.emqx.io:8084/mqtt',
];

// How long a relay may keep a game that nobody opens.
export const KEEP_DAYS = 7;
