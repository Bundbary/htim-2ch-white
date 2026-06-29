import { findScorm12Api, findScorm2004Api, ScormApiError } from '../scorm-api.js';
import { Scorm12Adapter } from './scorm-12-adapter.js';
import { Scorm2004Adapter } from './scorm-2004-adapter.js';

export class ScormAdapter {
  constructor({ api = null, version = 'auto', windowRef = null, autoInitialize = true, suspendDataLimitBytes } = {}) {
    this.api = api;
    this.version = version;
    this.windowRef = windowRef;
    this.autoInitialize = autoInitialize;
    this.suspendDataLimitBytes = suspendDataLimitBytes;
    this.delegate = null;
  }

  resolveDelegate() {
    if (this.delegate) return this.delegate;

    if (this.version === '2004') {
      this.delegate = new Scorm2004Adapter({
        api: this.api,
        windowRef: this.windowRef,
        autoInitialize: this.autoInitialize,
        suspendDataLimitBytes: this.suspendDataLimitBytes,
      });
      return this.delegate;
    }

    if (this.version === '1.2') {
      this.delegate = new Scorm12Adapter({
        api: this.api,
        windowRef: this.windowRef,
        autoInitialize: this.autoInitialize,
        suspendDataLimitBytes: this.suspendDataLimitBytes,
      });
      return this.delegate;
    }

    const windowRef = this.windowRef ?? globalThis.window;
    const api2004 = this.api?.Initialize ? this.api : findScorm2004Api(windowRef);
    if (api2004) {
      this.delegate = new Scorm2004Adapter({
        api: api2004,
        windowRef,
        autoInitialize: this.autoInitialize,
        suspendDataLimitBytes: this.suspendDataLimitBytes,
      });
      return this.delegate;
    }

    const api12 = this.api?.LMSInitialize ? this.api : findScorm12Api(windowRef);
    if (api12) {
      this.delegate = new Scorm12Adapter({
        api: api12,
        windowRef,
        autoInitialize: this.autoInitialize,
        suspendDataLimitBytes: this.suspendDataLimitBytes,
      });
      return this.delegate;
    }

    throw new ScormApiError('SCORM API not found');
  }

  get name() {
    return this.resolveDelegate().name;
  }

  initialize() {
    return this.resolveDelegate().initialize();
  }

  async handle(event) {
    return this.resolveDelegate().handle(event);
  }

  commit() {
    return this.resolveDelegate().commit();
  }

  finish() {
    return this.resolveDelegate().finish();
  }

  status() {
    return this.resolveDelegate().status();
  }
}
