/** Stands for a real Worker: records what it receives and emits what the test decides. */
export class WorkerMock {
    static instances = [];

    static reset() { WorkerMock.instances = []; }

    constructor(url) {
        this.url = String(url);
        this.listeners = [];
        this.sent = [];
        this.isTerminated = false;
        WorkerMock.instances.push(this);
    }

    postMessage(message) { this.sent.push(message); }

    terminate() { this.isTerminated = true; }

    addEventListener(type, listener) { this.listeners.push({ type, listener }); }

    removeEventListener(type, listener) {
        this.listeners = this.listeners.filter(entry => entry.type !== type || entry.listener !== listener);
    }

    emit(data) { this.dispatch('message', { data }); }

    fail(message) { this.dispatch('error', { message }); }

    dispatch(type, event) {
        for (const entry of [...this.listeners]) if (entry.type === type) entry.listener(event);
    }

    runs() { return this.sent.filter(({ type }) => type === 'run'); }
}
