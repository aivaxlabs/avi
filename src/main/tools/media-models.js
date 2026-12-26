export const MAX_REFERENCE_IMAGES = 16;

export function imageReferenceLimit(model) {
  if (!Array.isArray(model?.flags) || !model.flags.includes('AllowReferenceImage')) return 0;

  // 2026-12-25: Catalogs without per-model limits used Avi's original four-reference cap.
  const limit = model.maxReferenceImages ?? 4;
  return Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_REFERENCE_IMAGES) : 0;
}

function allowedModels(aivax, kind) {
  if (!aivax?.connected || !aivax[`${kind}GenerationEnabled`]) return [];
  const models = aivax[`${kind}GenerationModels`];
  return Array.isArray(models) ? models : [];
}

export function resolveGenerationModel(aivax, kind, requestedModel) {
  const models = allowedModels(aivax, kind);
  if (!models.length) {
    throw new Error(`AIVAX ${kind} generation is not enabled. Select models and enable it in Settings → AIVAX Features → Media.`);
  }
  if (requestedModel === undefined) {
    if (models.length === 1) return models[0];
    throw new Error(`model is required. Choose one of: ${models.join(', ')}.`);
  }
  if (!models.includes(requestedModel)) {
    throw new Error(`model is not allowed for ${kind} generation. Choose one of: ${models.join(', ')}.`);
  }
  return requestedModel;
}

export function generationKind(tool) {
  if (tool.name === 'generate_image') return 'image';
  if (tool.name === 'generate_audio') return 'audio';
  return null;
}

export function configureGenerationTools(tools, aivax) {
  return tools.flatMap((tool) => {
    const kind = generationKind(tool);
    if (!kind) return tool;
    const models = allowedModels(aivax, kind);
    if (!models.length) return [];
    if (models.length === 1) return tool;

    return {
      ...tool,
      inputSchema: {
        ...tool.inputSchema,
        properties: {
          ...tool.inputSchema.properties,
          model: {
            type: 'string',
            enum: [...models],
            description: `AIVAX ${kind} model to use for this request.`,
          },
        },
        required: [...tool.inputSchema.required, 'model'],
      },
    };
  });
}
