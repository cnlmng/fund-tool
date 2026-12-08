const SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const RX_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const TX_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
const PERIOD_MS = 100;
const CENTER_FRAME = '100000100100000000\r\n';

function channel(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(Math.max(0, Math.min(200, number))) : fallback;
}

function frame(values) {
  const channels = values || {};
  const yaw = channel(channels.yaw, 100);
  const throttle = channel(channels.throttle, 0);
  const roll = channel(channels.roll, 100);
  const pitch = channel(channels.pitch, 100);
  return [yaw, throttle, roll, pitch].map((value) => String(value).padStart(3, '0')).join('') +
    '0000' + (channels.imuControl === true ? '1' : '0') + '0\r\n';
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
  const fields = text.split(',');
  const batteryMatch = /^(-?\d+)%$/.exec(fields[0]);
  if (!batteryMatch && fields[0] !== '--%') return null;
  const percent = batteryMatch ? Number(batteryMatch[1]) : NaN;
  const status = {
    battery: Number.isInteger(percent) && percent >= 0 && percent <= 100 ? percent + '%' : '--',
    roll: '--', pitch: '--', yaw: '--', imuStatus: '未提供', imuSupported: false, imuActive: false
  };
  const imuFormat = fields[1];
  const hasYaw = imuFormat === 'Y' || imuFormat === 'y';
  if (fields[1] === 'C' && (fields.length === 2 || fields.length === 3 && fields[2] === '0')) {
    status.imuStatus = '校准中';
    status.imuSupported = fields.length === 3;
  } else if (fields[1] === 'E' && (fields.length === 2 || fields.length === 3 && fields[2] === '0')) {
    status.imuStatus = '不可用';
    status.imuSupported = fields.length === 3;
  } else if ((imuFormat === 'I' && (fields.length === 4 ||
      fields.length === 5 && /^[01]$/.test(fields[4]))) ||
      (hasYaw && fields.length === 5)) {
    status.imuSupported = hasYaw || fields.length === 5;
    status.imuStatus = '数据异常';
    if (/^-?\d{1,3}$/.test(fields[2]) && /^-?\d{1,3}$/.test(fields[3]) &&
        (!hasYaw || /^-?\d{1,3}$/.test(fields[4]))) {
      const roll = Number(fields[2]);
      const pitch = Number(fields[3]);
      const yaw = hasYaw ? Number(fields[4]) : 0;
      if (roll >= -180 && roll <= 180 && pitch >= -90 && pitch <= 90 &&
          (!hasYaw || yaw >= -180 && yaw <= 180)) {
        status.roll = String(roll);
        status.pitch = String(pitch);
        if (hasYaw) status.yaw = String(yaw);
        status.imuStatus = '正常';
        status.imuActive = hasYaw ? imuFormat === 'y' : fields.length === 5 && fields[4] === '1';
      }
    }
  }
  return status;
}

module.exports = {
  SERVICE_UUID, RX_UUID, TX_UUID, PERIOD_MS, CENTER_FRAME,
  frame, encodeFrame, parseStatus
};
