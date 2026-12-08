const protocol = require('./butterflyProtocol.js');

function call(api, method, options, timeout) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const timer = setTimeout(() => finish(reject, new Error(method + ' 超时')), timeout || 8000);
    function finish(callback, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      callback(value);
    }
    try {
      api[method](Object.assign({}, options, {
        success: (value) => finish(resolve, value),
        fail: (error) => finish(reject, error)
      }));
    } catch (error) {
      finish(reject, error);
    }
  });
}

function message(error) {
  return (error && (error.errMsg || error.message)) || '蓝牙操作失败';
}

class ButterflyBle {
  constructor(api, onEvent) {
    this.api = api;
    this.onEvent = onEvent;
    this.deviceId = null;
    this.serviceId = null;
    this.rxId = null;
    this.txId = null;
    this.ready = false;
    this.connecting = false;
    this.disconnecting = false;
    this.scanning = false;
    this.adapterOpen = false;
    this.disposed = false;
    this.session = 0;
    this.scanSession = 0;
    this.pending = null;
    this.writeTask = null;
    this.writeSession = null;
    this.scanTimer = null;
    this.onFound = (result) => this._found(result);
    this.onConnection = (result) => this._connection(result);
    this.onNotify = (result) => this._notify(result);
    api.onBluetoothDeviceFound(this.onFound);
    api.onBLEConnectionStateChange(this.onConnection);
    api.onBLECharacteristicValueChange(this.onNotify);
  }

  _emit(type, details) {
    if (!this.disposed) this.onEvent(Object.assign({ type: type }, details));
  }

  _current(session, deviceId) {
    return !this.disposed && this.session === session && this.deviceId === deviceId;
  }

  _resetConnection() {
    this.session++;
    this.deviceId = null;
    this.serviceId = null;
    this.rxId = null;
    this.txId = null;
    this.pending = null;
    this.ready = false;
    this.connecting = false;
    this.disconnecting = false;
  }

  _found(result) {
    if (!this.scanning) return;
    (result.devices || []).forEach((device) => {
      const name = (device.localName || '').trim() || (device.name || '').trim();
      if (name && device.deviceId) {
        this._emit('device', { deviceId: device.deviceId, name: name });
      }
    });
  }

  _connection(result) {
    if (result.connected || result.deviceId !== this.deviceId) return;
    const wasReady = this.ready;
    this._resetConnection();
    this._emit(wasReady ? 'lost' : 'failed', { message: '蓝牙连接已断开' });
  }

  _notify(result) {
    if (result.deviceId !== this.deviceId ||
        (result.serviceId || '').toLowerCase() !== (this.serviceId || '').toLowerCase() ||
        (result.characteristicId || '').toLowerCase() !== (this.txId || '').toLowerCase() ||
        !result.value) return;
    const status = protocol.parseStatus(result.value);
    if (status) this._emit('status', status);
  }

  async scan() {
    if (this.disposed || this.scanning || this.deviceId) return;
    const scanSession = ++this.scanSession;
    this.scanning = true;
    this._emit('scan', { on: true });
    try {
      await call(this.api, 'openBluetoothAdapter', { mode: 'central' }, 20000);
      this.adapterOpen = true;
      if (scanSession !== this.scanSession || this.disposed) {
        if (this.disposed) this.api.closeBluetoothAdapter({ fail() {} });
        return;
      }
      await call(this.api, 'startBluetoothDevicesDiscovery', { allowDuplicatesKey: false });
      if (scanSession !== this.scanSession || this.disposed) {
        this.api.stopBluetoothDevicesDiscovery({ fail() {} });
        return;
      }
      this.scanTimer = setTimeout(() => this.stopScan(), 8000);
    } catch (error) {
      if (scanSession === this.scanSession) {
        this.scanning = false;
        this._emit('scan', { on: false });
        this._emit('error', { message: message(error) });
      }
    }
  }

  stopScan() {
    this.scanSession++;
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = null;
    if (!this.scanning) return;
    this.scanning = false;
    this.api.stopBluetoothDevicesDiscovery({ fail() {} });
    this._emit('scan', { on: false });
  }

  async connect(deviceId) {
    if (this.disposed || this.deviceId || !deviceId) return;
    this.stopScan();
    const session = ++this.session;
    this.deviceId = deviceId;
    this.connecting = true;
    this._emit('connecting');
    try {
      await call(this.api, 'createBLEConnection', { deviceId: deviceId, timeout: 10000 }, 11000);
      if (!this._current(session, deviceId)) return;
      const services = await call(this.api, 'getBLEDeviceServices', { deviceId: deviceId });
      if (!this._current(session, deviceId)) return;
      const service = (services.services || []).find((item) => item.uuid.toLowerCase() === protocol.SERVICE_UUID);
      if (!service) throw new Error('未找到兼容的 BLE 服务');
      const result = await call(this.api, 'getBLEDeviceCharacteristics', {
        deviceId: deviceId, serviceId: service.uuid
      });
      if (!this._current(session, deviceId)) return;
      const characteristics = result.characteristics || [];
      const rx = characteristics.find((item) => item.uuid.toLowerCase() === protocol.RX_UUID && item.properties.write);
      const tx = characteristics.find((item) => item.uuid.toLowerCase() === protocol.TX_UUID && item.properties.notify);
      if (!rx || !tx) throw new Error('BLE 写入或通知特征不匹配');
      this.serviceId = service.uuid;
      this.rxId = rx.uuid;
      this.txId = tx.uuid;
      try {
        await call(this.api, 'notifyBLECharacteristicValueChange', {
          deviceId: deviceId, serviceId: service.uuid, characteristicId: tx.uuid,
          state: true, type: 'notification'
        });
      } catch (error) {
        this._emit('warning', { message: '电量通知不可用：' + message(error) });
      }
      if (!this._current(session, deviceId)) return;
      await this._write(protocol.CENTER_FRAME);
      if (!this._current(session, deviceId)) return;
      this.connecting = false;
      this.ready = true;
      this._emit('connected');
    } catch (error) {
      if (!this._current(session, deviceId)) return;
      this._resetConnection();
      this._emit('failed', { message: message(error) });
      await this._close(deviceId);
    }
  }

  _write(frame) {
    return call(this.api, 'writeBLECharacteristicValue', {
      deviceId: this.deviceId, serviceId: this.serviceId, characteristicId: this.rxId,
      value: protocol.encodeFrame(frame), writeType: 'write'
    }, 2500);
  }

  send(frame) {
    if (!this.ready || this.disconnecting || this.disposed) return;
    this.pending = frame;
    this._drain();
  }

  stop() {
    if (!this.ready || this.disposed) return Promise.resolve(false);
    this.pending = protocol.CENTER_FRAME;
    return this._drain();
  }

  _drain() {
    if (this.writeTask && this.writeSession === this.session) return this.writeTask;
    const session = this.session;
    const task = (async () => {
      while (this.pending && this.ready && this.session === session) {
        const frame = this.pending;
        this.pending = null;
        try {
          await this._write(frame);
        } catch (error) {
          if (this.session !== session) return false;
          this.pending = frame === protocol.CENTER_FRAME ? null : protocol.CENTER_FRAME;
          this._emit('writeError', { message: message(error) });
          if (frame === protocol.CENTER_FRAME) return false;
          continue;
        }
      }
      return true;
    })();
    this.writeTask = task;
    this.writeSession = session;
    task.finally(() => {
      if (this.writeTask === task) this.writeTask = null;
    });
    return task;
  }

  async _close(deviceId) {
    try {
      await call(this.api, 'closeBLEConnection', { deviceId: deviceId }, 3000);
    } catch (error) {
      this._emit('warning', { message: message(error) });
    }
  }

  async disconnect() {
    const deviceId = this.deviceId;
    if (!deviceId || this.disconnecting) return;
    const session = this.session;
    this.disconnecting = true;
    if (this.ready) await this.stop();
    if (!this._current(session, deviceId)) return;
    this._resetConnection();
    this._emit('disconnected');
    await this._close(deviceId);
  }

  async dispose() {
    if (this.disposed) return;
    this.stopScan();
    await this.disconnect();
    this.disposed = true;
    if (this.api.offBluetoothDeviceFound) this.api.offBluetoothDeviceFound();
    if (this.api.offBLEConnectionStateChange) this.api.offBLEConnectionStateChange(this.onConnection);
    if (this.api.offBLECharacteristicValueChange) this.api.offBLECharacteristicValueChange(this.onNotify);
    if (this.adapterOpen) this.api.closeBluetoothAdapter({ fail() {} });
  }
}

module.exports = ButterflyBle;
