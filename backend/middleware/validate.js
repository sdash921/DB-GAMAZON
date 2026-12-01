const { z } = require('zod');
function validate(schema, source = 'body') {
  return (req, res, next) => {
    const parsed = schema.safeParse(req[source]);
    if (!parsed.success) return res.status(400).json({ message: 'Validation failed', errors: parsed.error.issues.map(i => ({ field: i.path.join('.'), message: i.message })) });
    req[source] = parsed.data;
    next();
  };
}
const email = z.string().trim().email().max(254).transform(v => v.toLowerCase());
const password = z.string().min(8).max(72);
const authSchemas = {
  login: z.object({ email, password }).strict(),
  register: z.object({ first_name: z.string().trim().min(1).max(80), last_name: z.string().trim().min(1).max(80), phone: z.string().trim().min(5).max(25), email, password }).strict()
};
module.exports = { validate, authSchemas };
