import { connectMongo, disconnectMongo } from '#loaders/mongoose.js';
import { User } from '#modules/users/user.model.js';

await connectMongo();
try {
  const indexes = await User.collection.indexes();
  if (indexes.some(({ name }) => name === 'organisationId_1_email_1')) {
    await User.collection.dropIndex('organisationId_1_email_1');
  }
  await User.collection.createIndex(
    { organisationId: 1, email: 1 },
    {
      unique: true,
      name: 'org_email_unique_partial',
      partialFilterExpression: { email: { $type: 'string' } },
    },
  );
  await User.collection.createIndex(
    { organisationId: 1, registrationNumber: 1 },
    {
      unique: true,
      name: 'org_registration_number_unique',
      partialFilterExpression: { registrationNumber: { $type: 'string' } },
    },
  );
  process.stdout.write('Student email and registration number indexes are ready.\n');
} finally {
  await disconnectMongo();
}
