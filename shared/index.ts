export const diets = ["veg", "nonveg", "jain", "eggetarian"] as const;
export type Diet = typeof diets[number];
export interface Profile { diet: Diet; allergens: string[]; city: string; budget: number; address?: string; }
