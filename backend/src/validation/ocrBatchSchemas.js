const {z}=require('zod');
const id=z.string().uuid();
const short=z.string().max(200);
const text=z.string().max(10000);
const box=z.object({x:z.number().int().nonnegative(),y:z.number().int().nonnegative(),w:z.number().int().positive(),h:z.number().int().positive()}).strict();
const sourceBox=z.object(Object.fromEntries(['x','y','w','h'].map(k=>[k,z.number().min(-100000000).max(100000000)]))).strict();
const finding=z.object({id:short,geometry:sourceBox,text:text.optional(),order:z.number().int().positive().nullable().optional(),
  originalCoordinates:z.array(z.number()).max(8).optional(),transform:short.optional()}).strict();
const result=z.object({outcome:z.enum(['text','no_text','timeout','cancelled','unavailable','invalid_response','provider_error']),
  artifactRevision:short,imageFingerprint:z.string().regex(/^[a-f0-9]{64}$/),regionRevision:z.number().int().positive().optional(),
  cropFingerprint:z.string().regex(/^[a-f0-9]{64}$/).optional(),text:text.nullable().optional(),rawResponse:z.string().max(120000).nullable().optional(),
  truncated:z.boolean().nullable().optional(),invalidBlocks:z.number().int().nonnegative().nullable().optional(),finishReason:short.nullable().optional(),
  confidence:z.number().nullable().optional(),runtime:short,processing:z.array(short).max(12).optional(),
  executionSettings:z.object({maxNewTokens:z.number().int().positive().nullable(),dtype:short.nullable(),backend:short.nullable(),implementation:short.nullable().optional()}).strict().optional(),
  timings:z.record(z.string().max(40),z.number().nonnegative()).optional(),
  error:z.object({code:short,message:z.string().max(1000),retryable:z.boolean(),retryAfterMs:z.number().nonnegative().optional()}).strict().nullable().optional(),
  findings:z.array(finding).max(500).optional(),
}).strict();
const taskCommand=z.discriminatedUnion('type',[
  z.object({type:z.literal('start-task'),taskId:id,attemptId:id}).strict(),
  z.object({type:z.literal('result'),taskId:id,attemptId:id,result}).strict(),
  z.object({type:z.literal('retry'),taskId:id,automatic:z.boolean().optional()}).strict(),
]);
const command=z.discriminatedUnion('type',[
  z.object({type:z.literal('task-batch'),commands:z.array(taskCommand).min(1).max(6)}).strict(),
  z.object({type:z.literal('review-options'),ignoreCase:z.boolean(),auditRate:z.number().min(0).max(1)}).strict(),
  ...['pause','resume','cancel','freeze-audit','expand-review'].map(type=>z.object({type:z.literal(type)}).strict()),
  z.object({type:z.literal('start-task'),taskId:id,attemptId:id}).strict(),
  z.object({type:z.literal('result'),taskId:id,attemptId:id,result}).strict(),
  z.object({type:z.literal('retry'),taskId:id,automatic:z.boolean().optional()}).strict(),
  z.object({type:z.literal('retry-discovery'),taskId:id,pageRevision:z.number().int().positive(),confirmReset:z.literal(true)}).strict(),
  z.object({type:z.literal('review'),regionId:id,revision:z.number().int().positive(),kind:z.enum(['confirmed','corrected','deferred','rejected']),
    text:text.optional(),reason:z.string().max(1000).optional(),acknowledgeIncomplete:z.boolean().optional()}).strict(),
  ...['undo','redo'].map(type=>z.object({type:z.literal(type),regionId:id}).strict()),
  z.object({type:z.literal('geometry'),pageId:id,revision:z.number().int().positive(),replaceIds:z.array(id).max(20),geometries:z.array(box).min(1).max(20)}).strict(),
  z.object({type:z.literal('coverage'),pageId:id,revision:z.number().int().positive(),order:z.array(id).max(500),textless:z.boolean(),acknowledgeFindings:z.boolean()}).strict(),
]);
const lease=z.object({owner:id,fence:z.number().int().nonnegative()}).strict();
const create=z.object({chapterId:z.number().int().positive(),operationKey:id,config:z.object({
  voterKeys:z.array(short).min(1).max(20),discoveryKeys:z.array(short).max(3),policy:z.enum(['supermajority','unanimous','review-only']),
  supermajority:z.number().min(0.8).max(1).optional(),auditRate:z.number().min(0).max(1).optional(),ignoreCase:z.boolean().optional(),
  availability:z.record(short,z.object({available:z.boolean(),artifactRevision:short,
    maxNewTokens:z.number().int().min(16).max(2048).optional(),dtype:short.optional(),backend:short.optional()}).strict()),
}).strict()}).strict();
module.exports={id,command,lease,create,result};
