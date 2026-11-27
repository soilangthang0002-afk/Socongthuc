import { Type } from '@google/genai';
import type { AiOperation } from './aiConfig.ts';

const confidenceSchema = {
  type: Type.STRING,
  enum: ['high', 'medium', 'low'],
};

export const AI_RESPONSE_SCHEMAS: Record<AiOperation, Record<string, unknown>> = {
  recipe_cleanup: {
    type: Type.OBJECT,
    properties: {
      vietnameseName: { type: Type.STRING },
      originalName: { type: Type.STRING },
      description: { type: Type.STRING },
      tips: { type: Type.STRING },
      cleanedIngredients: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            ingredientId: { type: Type.STRING },
            nameVi: { type: Type.STRING },
            preparationNote: { type: Type.STRING },
            confidence: confidenceSchema,
            warning: { type: Type.STRING, nullable: true },
          },
          required: ['ingredientId', 'nameVi', 'preparationNote', 'confidence'],
        },
      },
      cleanedSteps: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            stepId: { type: Type.STRING },
            title: { type: Type.STRING },
            description: { type: Type.STRING },
            note: { type: Type.STRING },
            confidence: confidenceSchema,
            warning: { type: Type.STRING, nullable: true },
          },
          required: ['stepId', 'title', 'description', 'note', 'confidence'],
        },
      },
      warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: [
      'vietnameseName',
      'originalName',
      'description',
      'tips',
      'cleanedIngredients',
      'cleanedSteps',
      'warnings',
    ],
  },

  ingredient_translation: {
    type: Type.OBJECT,
    properties: {
      items: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            ingredientId: { type: Type.STRING },
            nameVi: { type: Type.STRING },
            nameCs: { type: Type.STRING },
            isApproximate: { type: Type.BOOLEAN },
            explanation: { type: Type.STRING, nullable: true },
            confidence: confidenceSchema,
            warning: { type: Type.STRING, nullable: true },
          },
          required: ['ingredientId', 'nameVi', 'nameCs', 'isApproximate', 'confidence'],
        },
      },
      warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['items', 'warnings'],
  },

  ingredient_normalization: {
    type: Type.OBJECT,
    properties: {
      items: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            ingredientId: { type: Type.STRING },
            currentNameVi: { type: Type.STRING },
            suggestedNameVi: { type: Type.STRING },
            reason: { type: Type.STRING },
            confidence: confidenceSchema,
            warning: { type: Type.STRING, nullable: true },
          },
          required: [
            'ingredientId',
            'currentNameVi',
            'suggestedNameVi',
            'reason',
            'confidence',
          ],
        },
      },
      warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['items', 'warnings'],
  },

  category_suggestion: {
    type: Type.OBJECT,
    properties: {
      suggestions: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            mainCategory: { type: Type.STRING, enum: ['food', 'beverage', 'sauce'] },
            subCategoryId: { type: Type.STRING },
            reason: { type: Type.STRING },
            confidence: confidenceSchema,
          },
          required: ['mainCategory', 'subCategoryId', 'reason', 'confidence'],
        },
      },
      uncertain: { type: Type.BOOLEAN },
      warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['suggestions', 'uncertain', 'warnings'],
  },

  recipe_review: {
    type: Type.OBJECT,
    properties: {
      summary: { type: Type.STRING },
      findings: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            area: {
              type: Type.STRING,
              enum: ['ingredients', 'steps', 'yield', 'timing', 'clarity', 'other'],
            },
            severity: { type: Type.STRING, enum: ['info', 'warning'] },
            targetId: { type: Type.STRING, nullable: true },
            message: { type: Type.STRING },
            suggestion: { type: Type.STRING, nullable: true },
          },
          required: ['area', 'severity', 'message'],
        },
      },
      warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['summary', 'findings', 'warnings'],
  },

  czech_assistance: {
    type: Type.OBJECT,
    properties: {
      recipeTitleCs: { type: Type.STRING },
      ingredientGuides: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            ingredientId: { type: Type.STRING },
            nameVi: { type: Type.STRING },
            directTranslationCs: { type: Type.STRING },
            czechSearchTerms: { type: Type.ARRAY, items: { type: Type.STRING } },
            isExactMatch: { type: Type.BOOLEAN },
            culturalOrSubstituteNote: { type: Type.STRING, nullable: true },
            confidence: confidenceSchema,
          },
          required: [
            'ingredientId',
            'nameVi',
            'directTranslationCs',
            'czechSearchTerms',
            'isExactMatch',
            'confidence',
          ],
        },
      },
      terminologyNotes: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            termVi: { type: Type.STRING },
            termCs: { type: Type.STRING },
            note: { type: Type.STRING },
          },
          required: ['termVi', 'termCs', 'note'],
        },
      },
      warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['recipeTitleCs', 'ingredientGuides', 'terminologyNotes', 'warnings'],
  },

  recipe_extraction: {
    type: Type.OBJECT,
    properties: {
      status: {
        type: Type.STRING,
        enum: ['single_recipe', 'multiple_recipes', 'no_recipe'],
      },
      candidates: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            summary: { type: Type.STRING },
          },
          required: ['title', 'summary'],
        },
      },
      recipe: {
        type: Type.OBJECT,
        nullable: true,
        properties: {
          vietnameseName: { type: Type.STRING },
          originalName: { type: Type.STRING },
          description: { type: Type.STRING },
          sourceLanguage: { type: Type.STRING },
          cuisineOrigin: { type: Type.STRING },
          mainCategory: { type: Type.STRING, enum: ['food', 'beverage', 'sauce'] },
          subCategoryId: { type: Type.STRING },
          categoryConfidence: confidenceSchema,
          yieldValue: { type: Type.NUMBER, nullable: true },
          yieldUnit: { type: Type.STRING },
          yieldLabel: { type: Type.STRING },
          yieldConfidence: confidenceSchema,
          preparationTime: { type: Type.INTEGER, nullable: true },
          cookingTime: { type: Type.INTEGER, nullable: true },
          totalTime: { type: Type.INTEGER, nullable: true },
          sourceAuthor: { type: Type.STRING },
          originalTitle: { type: Type.STRING },
          tips: { type: Type.STRING },
          cookingNotes: { type: Type.STRING },
          ingredientGroups: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                key: { type: Type.STRING },
                name: { type: Type.STRING },
              },
              required: ['key', 'name'],
            },
          },
          ingredients: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                originalName: { type: Type.STRING },
                nameVi: { type: Type.STRING },
                nameCs: { type: Type.STRING },
                quantity: { type: Type.STRING },
                unit: { type: Type.STRING },
                preparationNote: { type: Type.STRING },
                groupKey: { type: Type.STRING, nullable: true },
                optional: { type: Type.BOOLEAN },
                isApproximateTranslation: { type: Type.BOOLEAN },
                confidence: confidenceSchema,
                uncertaintyReason: { type: Type.STRING, nullable: true },
              },
              required: [
                'originalName',
                'nameVi',
                'nameCs',
                'quantity',
                'unit',
                'preparationNote',
                'optional',
                'isApproximateTranslation',
                'confidence',
              ],
            },
          },
          steps: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                duration: { type: Type.INTEGER, nullable: true },
                temperature: { type: Type.NUMBER, nullable: true },
                temperatureUnit: { type: Type.STRING, enum: ['C', 'F'] },
                note: { type: Type.STRING },
                confidence: confidenceSchema,
              },
              required: [
                'title',
                'description',
                'temperatureUnit',
                'note',
                'confidence',
              ],
            },
          },
        },
        required: [
          'vietnameseName',
          'originalName',
          'description',
          'sourceLanguage',
          'cuisineOrigin',
          'mainCategory',
          'subCategoryId',
          'categoryConfidence',
          'yieldUnit',
          'yieldLabel',
          'yieldConfidence',
          'sourceAuthor',
          'originalTitle',
          'tips',
          'cookingNotes',
          'ingredientGroups',
          'ingredients',
          'steps',
        ],
      },
      warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ['status', 'candidates', 'warnings'],
  },
};
