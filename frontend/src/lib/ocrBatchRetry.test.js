import {it,expect,vi} from 'vitest';
import {retryTransient,abortableDelay} from './ocrBatchRetry';

it('retries transient errors with bounded backoff and respects Retry-After',async()=>{
    const wait=vi.fn(),operation=vi.fn().mockRejectedValueOnce({response:{status:429,headers:{'retry-after':'2'}}})
        .mockRejectedValueOnce({code:'ERR_NETWORK'}).mockResolvedValue('saved');
    expect(await retryTransient(operation,{wait,random:()=>0.5})).toBe('saved');
    expect(wait.mock.calls.map(c=>c[0])).toEqual([2000,1500]);
    const persistent=vi.fn().mockRejectedValue({response:{status:503}});
    await expect(retryTransient(persistent,{wait})).rejects.toMatchObject({response:{status:503}});
    expect(persistent).toHaveBeenCalledTimes(3);
});
it.each([401,403,409,422])('does not retry authentication, permissions, conflicts or invalid input: %i',async status=>{
    const operation=vi.fn().mockRejectedValue({response:{status}});
    await expect(retryTransient(operation)).rejects.toMatchObject({response:{status}});
    expect(operation).toHaveBeenCalledOnce();
});
it('keeps long quota waits visible and aborts pending backoff',async()=>{
    const wait=vi.fn();
    await expect(retryTransient(()=>Promise.reject({response:{status:429,headers:{'retry-after':'120'}}}),{wait})).rejects.toBeDefined();
    expect(wait).not.toHaveBeenCalled();
    const controller=new AbortController(),pending=abortableDelay(10000,controller.signal);controller.abort();
    await expect(pending).rejects.toMatchObject({name:'AbortError'});
});
