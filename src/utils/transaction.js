import mongoose from 'mongoose';

// All reads and writes inside the callback use the same MongoDB session.
mongoose.set('transactionAsyncLocalStorage', true);
export const transaction = (fn) => mongoose.connection.transaction(fn);
