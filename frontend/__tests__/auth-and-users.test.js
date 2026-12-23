const validate = require('../src/apps/register-users/validate');
const hashPassword = require('../src/apps/register-users/hash-password');
const ensureNoExistingIdentity = require('../src/apps/register-users/ensure-there-was-no-existing-identity');
const validatePassword = require('../src/apps/authenticate/validate-password');
const ensureUserCredentialFound = require('../src/apps/authenticate/ensure-user-credential-found');
const ensureUserFound = require('../src/apps/manage-users/ensure-user-found');

const ValidationError = require('../src/errors/validation-error');
const CredentialsMismatchError = require('../src/errors/credential-mismatch-error');
const NotFoundError = require('../src/errors/not-found-error');

describe('register-users helpers', () => {
    it('accepts valid email and password', () => {
        const ctx = { attributes: { email: 'user@example.com', password: 'password123' } };
        expect(validate(ctx)).toBe(ctx);
    });

    it('rejects invalid email or short password', () => {
        expect(() => validate({ attributes: { email: 'bad', password: '123' } })).toThrow(ValidationError);
    });

    it('hashes password onto context', async () => {
        const ctx = await hashPassword({ attributes: { password: 'password123' } });
        expect(ctx.passwordHash).toBeDefined();
        expect(ctx.passwordHash).not.toBe('password123');
    });

    it('throws ValidationError when identity already exists', () => {
        const ctx = { existingIdentity: null };
        expect(ensureNoExistingIdentity(ctx)).toBe(ctx);
        expect(() => ensureNoExistingIdentity({ existingIdentity: { id: '1' } })).toThrow(ValidationError);
    });
});

describe('authenticate and manage-users helpers', () => {
    it('validates matching password and rejects mismatch', async () => {
        const { passwordHash } = await hashPassword({ attributes: { password: 'secret-pw' } });
        const validCtx = { password: 'secret-pw', userCredential: { passwordHash } };
        await expect(validatePassword(validCtx)).resolves.toBe(validCtx);

        const badCtx = { password: 'wrong-pw', userCredential: { passwordHash } };
        await expect(validatePassword(badCtx)).rejects.toThrow(CredentialsMismatchError);
    });

    it('throws NotFoundError when user credential or user is missing', () => {
        const credCtx = { userCredential: { id: 'u1' } };
        expect(ensureUserCredentialFound(credCtx)).toBe(credCtx);
        expect(() => ensureUserCredentialFound({ userCredential: null })).toThrow(NotFoundError);

        const userCtx = { user: { id: 'u1' } };
        expect(ensureUserFound(userCtx)).toBe(userCtx);
        expect(() => ensureUserFound({ user: null })).toThrow(NotFoundError);
    });
});
