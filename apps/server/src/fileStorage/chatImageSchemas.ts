import { z } from 'zod'

const side = z.number().int().min(1).max(4096)
const region = z.object({
  left: z.number().int().nonnegative(), top: z.number().int().nonnegative(),
  width: z.number().int().positive(), height: z.number().int().positive()
}).strict()

export const chatReadInput = {
  path: z.string().max(1200), offset: z.number().int().min(0).default(0),
  region: region.optional(), zoom: z.number().min(1).max(8).optional()
}

const transform = z.object({
  crop: region.optional(), rotate: z.union([z.literal(90), z.literal(180), z.literal(270)]).optional(),
  width: side.optional(), height: side.optional(), format: z.enum(['png', 'jpeg', 'webp']).optional()
}).strict()

export const chatDrawInput = {
  prompt: z.string().trim().min(1).max(8000).optional(), size: z.string().max(12).optional(),
  source: z.string().max(1200).optional(), transform: transform.optional()
}

export type ImageView = { region?: z.infer<typeof region>; zoom?: number }
export type ImageTransform = z.infer<typeof transform>
