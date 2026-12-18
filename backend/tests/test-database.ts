// Use a separate database by default. An empty URL would otherwise fall back to seeded gym_nexus.
export const testDatabaseUrl = process.env.DATABASE_URL || 'postgresql://gym_nexus:gym_nexus_dev@localhost:15432/gym_nexus_test';
