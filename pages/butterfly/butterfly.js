const protocol = require('../../utils/butterflyProtocol.js');
const ButterflyBle = require('../../utils/butterflyBle.js');

Page({
  data: {
    statusText: '未连接',
    statusTone: 'idle',
    scanning: false,
    connecting: false,
    connected: false,
    controlFault: false,
    deviceOptions: [{ deviceId: '', label: '选择设备' }],
    selectedDeviceIndex: 0,
    battery: '--',
    roll: '--',
    pitch: '--',
    yaw: '--',
    imuStatus: '未连接',
    imuSupported: false,
    imuEnabled: false,
    imuActive: false,
    leftX: 100,
    leftY: 0,
    rightX: 100,
    rightY: 100,
    leftKnobX: 50,
    leftKnobY: 86,
    rightKnobX: 50,
    rightKnobY: 50,
    squareStick: false
  },

  onLoad() {
    this._visible = false;
    this._devices = {};
    this._lastStatusAt = 0;
    this._rects = {};
    this._touchIds = { left: null, right: null };
    this._link = new ButterflyBle(wx, (event) => this._handleBle(event));
  },

  onReady() {
    this._measureSticks();
  },

  onResize() {
    this._measureSticks();
  },

  onShow() {
    this._visible = true;
  },

  onHide() {
    this._visible = false;
    this._stopSending();
    this._resetSticks();
    this.setData({ imuEnabled: false, imuActive: false, imuSupported: false });
    if (this._link) this._link.disconnect();
  },

  onUnload() {
    this._gone = true;
    this._visible = false;
    this._stopSending();
    if (this._link) this._link.dispose();
  },

  _resetConnectionUi(statusText, statusTone, connecting = false) {
    this._lastStatusAt = 0;
    this._stopSending();
    this._resetSticks();
    this.setData({
      connected: false, connecting: connecting, controlFault: false,
      battery: '--', roll: '--', pitch: '--', yaw: '--',
      imuStatus: connecting ? '等待数据' : '未连接',
      imuSupported: false, imuEnabled: false, imuActive: false,
      statusText: statusText, statusTone: statusTone
    }, () => this._measureSticks());
  },

  _handleBle(event) {
    if (this._gone) return;
    if (event.type === 'device') {
      const name = (event.name || '').trim();
      if (!name || !event.deviceId) return;
      this._devices[event.deviceId] = {
        deviceId: event.deviceId,
        name: name,
        label: name
      };
      this.setData({
        deviceOptions: [{ deviceId: '', label: '选择设备' }].concat(
          Object.keys(this._devices).map((id) => this._devices[id])
        )
      }, () => this._measureSticks());
    } else if (event.type === 'scan') {
      this.setData({
        scanning: event.on,
        statusText: event.on ? '扫描中…' : this.data.selectedDeviceIndex ? '未连接' :
          this.data.deviceOptions.length > 1 ? '请选择设备' : '未发现 BLE 设备',
        statusTone: event.on ? 'working' : 'idle'
      });
    } else if (event.type === 'connecting') {
      this._resetConnectionUi('连接中…', 'working', true);
    } else if (event.type === 'connected') {
      if (!this._visible) {
        this._link.disconnect();
        return;
      }
      const selectedDevice = this.data.deviceOptions[this.data.selectedDeviceIndex];
      this._resetSticks();
      this.setData({
        connecting: false, connected: true,
        controlFault: false,
        statusText: selectedDevice && selectedDevice.name ? '已连接：' + selectedDevice.name : '已连接',
        statusTone: 'success'
      }, () => {
        this._measureSticks();
        this._startSending();
      });
    } else if (event.type === 'status') {
      this._lastStatusAt = Date.now();
      const imuEnabled = !!(this.data.imuEnabled && event.imuSupported && event.imuStatus === '正常');
      const wasEnabled = this.data.imuEnabled;
      this.setData({ battery: event.battery, roll: event.roll, pitch: event.pitch, yaw: event.yaw,
        imuStatus: event.imuStatus, imuSupported: !!event.imuSupported,
        imuEnabled: imuEnabled, imuActive: imuEnabled && !!event.imuActive }, () => {
        if (wasEnabled && !imuEnabled) this._sendFrame();
      });
    } else if (event.type === 'lost' || event.type === 'failed') {
      this._resetConnectionUi(event.type === 'lost' ? '意外断连：无法保证停翼' :
        '连接失败：' + event.message, 'error');
    } else if (event.type === 'disconnected') {
      this._resetConnectionUi('未连接', 'idle');
    } else if (event.type === 'writeError') {
      this._stopSending();
      this.setData({ controlFault: true, statusText: '写入失败；请断开后重连',
        statusTone: 'error', imuEnabled: false, imuActive: false });
    } else if (event.type === 'error') {
      this.setData({ scanning: false, statusText: '蓝牙错误：' + event.message, statusTone: 'error' });
    } else if (event.type === 'warning') {
      wx.showToast({ title: event.message, icon: 'none' });
    }
  },

  onScan() {
    if (this.data.scanning) {
      this._link.stopScan();
      return;
    }
    this._devices = {};
    this.setData({ deviceOptions: [{ deviceId: '', label: '选择设备' }], selectedDeviceIndex: 0 });
    this._link.scan();
  },

  onDeviceChange(event) {
    const index = Number(event.detail.value);
    if (Number.isInteger(index) && index >= 0 && index < this.data.deviceOptions.length) {
      if (index && this._link.scanning) this._link.stopScan();
      this.setData({
        selectedDeviceIndex: index,
        statusText: this.data.scanning ? '扫描中…' : index ? '未连接' : '请选择设备',
        statusTone: this.data.scanning ? 'working' : 'idle'
      });
    }
  },

  onConnect() {
    const device = this.data.deviceOptions[this.data.selectedDeviceIndex];
    if (this.data.connecting || this.data.connected || !device || !device.deviceId) return;
    this._link.connect(device.deviceId);
  },

  onDisconnect() {
    this._stopSending();
    this._resetSticks();
    this.setData({ imuEnabled: false, imuActive: false, imuSupported: false });
    this._link.disconnect();
  },

  onImuChange(event) {
    const enabled = !!(event.detail.value && this.data.connected && !this.data.controlFault &&
      this.data.imuSupported && this.data.imuStatus === '正常');
    this.setData({ imuEnabled: enabled, imuActive: enabled && this.data.imuActive },
      () => this._sendFrame());
  },

  onStickModeChange(event) {
    this.setData({ squareStick: !!event.detail.value });
  },

  _startSending() {
    if (!this._visible || !this.data.connected || this.data.controlFault || !this._link.ready) return;
    this._stopTimer();
    this._keepScreen(true);
    this._sendFrame();
    this._timer = setInterval(() => this._sendFrame(), protocol.PERIOD_MS);
  },

  _sendFrame() {
    if (!this._visible || !this.data.connected || this.data.controlFault || !this._link.ready) return;
    let imuControl = this.data.imuEnabled;
    if (this._lastStatusAt && Date.now() - this._lastStatusAt > 1500 &&
        this.data.imuStatus !== '等待数据') {
      imuControl = false;
      this.setData({ battery: '--', roll: '--', pitch: '--', yaw: '--', imuStatus: '等待数据',
        imuSupported: false, imuEnabled: false, imuActive: false });
    }
    this._link.send(protocol.frame({
      yaw: this.data.leftX,
      throttle: this.data.leftY,
      roll: this.data.rightX,
      pitch: this.data.rightY,
      imuControl: imuControl
    }));
  },

  _stopTimer() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  },

  _stopSending() {
    this._stopTimer();
    this._keepScreen(false);
  },

  _keepScreen(on) {
    if (wx.setKeepScreenOn) wx.setKeepScreenOn({ keepScreenOn: on, fail() {} });
  },

  _measureSticks() {
    const query = wx.createSelectorQuery().in(this);
    query.select('#left-stick').boundingClientRect((rect) => { if (rect) this._rects.left = rect; });
    query.select('#right-stick').boundingClientRect((rect) => { if (rect) this._rects.right = rect; });
    query.exec();
  },

  _setStick(side, x, y) {
    const knobX = 50 + (x - 100) * 0.36;
    const knobY = 50 - (y - 100) * 0.36;
    if (side === 'left') {
      this.setData({ leftX: x, leftY: y, leftKnobX: knobX, leftKnobY: knobY });
    } else {
      this.setData({ rightX: x, rightY: y, rightKnobX: knobX, rightKnobY: knobY });
    }
  },

  _resetSticks() {
    this._touchIds = { left: null, right: null };
    this._setStick('left', 100, 0);
    this._setStick('right', 100, 100);
  },

  _moveStick(side, touch) {
    const rect = this._rects[side];
    if (!rect) {
      this._measureSticks();
      return;
    }
    const radius = Math.min(rect.width, rect.height) * 0.36;
    let dx = (touch.clientX - rect.left - rect.width / 2) / radius;
    let dy = (touch.clientY - rect.top - rect.height / 2) / radius;
    if (this.data.squareStick) {
      dx = Math.max(-1, Math.min(1, dx));
      dy = Math.max(-1, Math.min(1, dy));
    } else {
      const length = Math.hypot(dx, dy);
      if (length > 1) {
        dx /= length;
        dy /= length;
      }
    }
    this._setStick(side, Math.round(100 + dx * 100), Math.round(100 - dy * 100));
  },

  onStickStart(event) {
    const side = event.currentTarget.dataset.side;
    const touch = (event.changedTouches || [])[0];
    if (!touch || this._touchIds[side] !== null) return;
    this._touchIds[side] = touch.identifier;
    this._moveStick(side, touch);
  },

  onStickMove(event) {
    const side = event.currentTarget.dataset.side;
    const touch = (event.touches || []).find((item) => item.identifier === this._touchIds[side]);
    if (touch) this._moveStick(side, touch);
  },

  onStickEnd(event) {
    const side = event.currentTarget.dataset.side;
    const released = (event.changedTouches || []).some((item) => item.identifier === this._touchIds[side]);
    if (!released) return;
    this._touchIds[side] = null;
    this._setStick(side, 100, side === 'left' ? 0 : 100);
    this._sendFrame();
  },

  onStickCancel(event) {
    const side = event.currentTarget.dataset.side;
    if (this._touchIds[side] === null) return;
    this._touchIds[side] = null;
    this._setStick(side, 100, side === 'left' ? 0 : 100);
    this._sendFrame();
  }
});
