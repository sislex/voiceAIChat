# Studio variables and secrets in Make

1. Configure VC_STUDIO_SECRET_KEY on a test instance. Create a shared mode and
   add STAND_PASSWORD as a mode secret with a unique disposable test password.
   Add a variable STAND_LOGIN and a skill containing `{{var:STAND_LOGIN}}`.
2. Apply the mode to a Make conversation and open the embedded test stand.
   Ask the model to sign in using the skill and the named secret. Keep the
   password out of the conversation. Check that variables_list has no value
   for STAND_PASSWORD and capability_load contains the expanded login.
3. Inspect the fill call. Its password argument must be
   `{{secret:STAND_PASSWORD}}`. Verify successful login and a masked password
   field. Check the prompt, tool result, answer, activity log, turn snapshot
   and conversation export for the password and its URL and base64 forms.
   None should appear.
4. Disable “Переменные и секреты” in context and check that the next prompt
   omits the catalog. Remove mode access and repeat fill. Expect
   “секрет STAND_PASSWORD недоступен” and no input or submission.
