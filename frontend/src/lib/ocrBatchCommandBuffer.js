// A short collection window amortizes durable RPCs across independent workers.
// Every caller still waits for its own transaction before running/continuing.
export function createTaskCommandBuffer(send, { delay = 20, maxBytes = 500_000 } = {}) {
    let pending = [], timer = null;
    const flush = () => {
        clearTimeout(timer);timer=null;
        while(pending.length) {
            const entries=[];let bytes=0;
            while(pending.length&&entries.length<6) {
                const size=new TextEncoder().encode(JSON.stringify(pending[0].command)).length;
                if(entries.length&&bytes+size>maxBytes)break;
                bytes+=size;entries.push(pending.shift());
            }
            const command=entries.length===1?entries[0].command:{type:'task-batch',commands:entries.map(e=>e.command)};
            const key=entries.length===1?entries[0].key:crypto.randomUUID();
            Promise.resolve(send(command,key)).then(
                state=>entries.forEach(e=>e.resolve(state)),error=>entries.forEach(e=>e.reject(error)));
        }
    };
    return {
        send(command,key) {
            if(!['start-task','result','retry'].includes(command.type)) {flush();return send(command,key);}
            return new Promise((resolve,reject)=>{
                pending.push({command,key,resolve,reject});
                if(pending.length>=6)flush();else if(!timer)timer=setTimeout(flush,delay);
            });
        },
        close() {
            clearTimeout(timer);timer=null;
            const error=new DOMException('Analyse interrompue.','AbortError');
            pending.splice(0).forEach(e=>e.reject(error));
        },
    };
}
