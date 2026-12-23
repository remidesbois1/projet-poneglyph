import {it,expect,vi} from 'vitest';
import {createTaskCommandBuffer} from './ocrBatchCommandBuffer';

it('commits six independent task starts together and resolves only after persistence',async()=>{
    let commit;const send=vi.fn(()=>new Promise(resolve=>{commit=resolve;}));
    const buffer=createTaskCommandBuffer(send),done=vi.fn();
    const promises=Array.from({length:6},(_,i)=>buffer.send({type:'start-task',taskId:`t${i}`},`op${i}`).then(done));
    expect(send).toHaveBeenCalledOnce();expect(send.mock.calls[0][0].commands).toHaveLength(6);expect(done).not.toHaveBeenCalled();
    commit({revision:7});await Promise.all(promises);expect(done).toHaveBeenCalledTimes(6);buffer.close();
});
it('flushes queued results ahead of pause and preserves failure for every waiting worker',async()=>{
    const failure=new Error('offline'),send=vi.fn().mockRejectedValue(failure),buffer=createTaskCommandBuffer(send);
    const first=buffer.send({type:'result',taskId:'a'},'one'),second=buffer.send({type:'result',taskId:'b'},'two');
    const pause=buffer.send({type:'pause'},'pause');
    const results=await Promise.allSettled([first,second,pause]);
    expect(send.mock.calls.map(c=>c[0].type)).toEqual(['task-batch','pause']);
    expect(results.every(r=>r.status==='rejected'&&r.reason===failure)).toBe(true);buffer.close();
});
it('bounds payload bytes and cancels unsent entries on unmount',async()=>{
    const send=vi.fn().mockResolvedValue({}),buffer=createTaskCommandBuffer(send,{maxBytes:100});
    const first=buffer.send({type:'result',text:'é'.repeat(40)},'a'),second=buffer.send({type:'result',text:'é'.repeat(40)},'b');
    const control=buffer.send({type:'pause'},'c');await Promise.all([first,second,control]);
    expect(send.mock.calls.map(c=>c[0].type)).toEqual(['result','result','pause']);
    const pending=buffer.send({type:'start-task'},'d');buffer.close();await expect(pending).rejects.toMatchObject({name:'AbortError'});
    expect(send).toHaveBeenCalledTimes(3);
});
