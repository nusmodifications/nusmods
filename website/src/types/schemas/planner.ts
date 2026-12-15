import { z } from 'zod';

export const PlannerTimeSchema = z
  .object({
    id: z.string(),
    year: z.string(),
    semester: z.number(),
    index: z.number(),
    moduleCode: z.string().optional(),
    placeholderId: z.string().optional(),
  })
  .refine((data) => data.placeholderId || data.moduleCode, {
    message: 'moduleCode is required if placeholderId is not provided',
    path: ['moduleCode'],
  });

export const CustomModuleSchema = z.object({
  title: z.string().nullable().optional(),
  moduleCredit: z.number(),
});

export const CustomModuleDataSchema = z.record(z.string(), CustomModuleSchema);

export const PlannerStateSchema = z
  .object({
    minYear: z.string(),
    maxYear: z.string(),
    iblocs: z.boolean(),
    ignorePrereqCheck: z.boolean().optional(),
    modules: z.record(z.string(), PlannerTimeSchema),
    custom: CustomModuleDataSchema,
    // Default so that exports from before this field existed remain importable
    programmes: z.array(z.string()).default([]),
  })
  .strip();
