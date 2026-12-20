import { loader } from 'fumadocs-core/source';
import { pageSchema } from 'fumadocs-core/source/schema';
import { defineDocs } from 'fumadocs-mdx/macro';
import { z } from 'zod';

export const AUDIENCE_VALUES = ['Everyone', 'Signed-in members', 'Editors', 'Administrators'] as const;

export type GuideAudience = (typeof AUDIENCE_VALUES)[number];

const guideFrontmatterSchema = pageSchema.extend({
  description: z.string().min(1),
  part: z.number().int().min(1).max(5),
  audience: z.enum(AUDIENCE_VALUES),
  optionalFeature: z.boolean(),
  route: z.string().nullable(),
  screenshot: z.string().nullable(),
});

const docs = defineDocs({
  dir: 'content/docs',
  docs: {
    schema: guideFrontmatterSchema,
  },
});

export const docsClient = docs.client();

export const source = loader({
  baseUrl: '/',
  source: docs.toFumadocsSource(),
});
