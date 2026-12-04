const SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const RX_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const TX_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
const PERIOD_MS = 100;
const STOP_FRAME = '100000100100000000\r\n';

function channel(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(Math.max(0, Math.min(200, number))) : fallback;
}

function frame(values, outputOn) {
  const channels = values || {};
  const yaw = channel(channels.yaw, 100);
  const throttle = outputOn ? channel(channels.throttle, 0) : 0;
  const roll = channel(channels.roll, 100);
  const pitch = channel(channels.pitch, 100);
  return [yaw, throttle, roll, pitch].map((value) => String(value).padStart(3, '0')).join('') + '000000\r\n';
}

function encodeFrame(text) {
  if (!/^\d{18}\r\n$/.test(text)) throw new Error('控制帧格式错误');
  const buffer = new ArrayBuffer(20);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return buffer;
}

function parseStatus(buffer) {
  const text = String.fromCharCode.apply(null, new Uint8Array(buffer));
  const match = /^(-?\d+)%,/.exec(text);
  const percent = match ? Number(match[1]) : NaN;
  return {
    battery: Number.isInteger(percent) && percent >= 0 && percent <= 100 ? percent + '%' : '--'
  };
}

module.exports = {
  SERVICE_UUID, RX_UUID, TX_UUID, PERIOD_MS, STOP_FRAME,
  frame, encodeFrame, parseStatus
};
