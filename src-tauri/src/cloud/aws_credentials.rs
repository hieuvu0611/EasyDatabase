//! Bridge from the AWS SDK's standard credential chain (env vars, `~/.aws` profile,
//! SSO, credential_process, assume-role, IMDS/ECS) to `object_store`, which on its own
//! does not read `~/.aws/config` or SSO sessions.

use std::sync::Arc;

use async_trait::async_trait;
use aws_config::BehaviorVersion;
use aws_credential_types::provider::{ProvideCredentials, SharedCredentialsProvider};
use object_store::aws::AwsCredential;
use object_store::CredentialProvider;

use crate::error::AppError;

const NO_LOGIN_MSG: &str = "No AWS credentials found on this machine (run `aws configure` or `aws sso login`, or switch to access key mode)";

/// Holds only the SDK provider handle; its `Debug` never prints key material.
#[derive(Debug)]
struct MachineCredentials(SharedCredentialsProvider);

#[async_trait]
impl CredentialProvider for MachineCredentials {
    type Credential = AwsCredential;

    /// Called per request; the SDK provider caches and refreshes temporary credentials.
    async fn get_credential(&self) -> object_store::Result<Arc<AwsCredential>> {
        let c = self
            .0
            .provide_credentials()
            .await
            .map_err(|e| object_store::Error::Generic {
                store: "S3",
                source: Box::new(e),
            })?;
        Ok(Arc::new(AwsCredential {
            key_id: c.access_key_id().to_string(),
            secret_key: c.secret_access_key().to_string(),
            token: c.session_token().map(str::to_string),
        }))
    }
}

/// Resolve the machine's AWS login, failing early with a clear message if none is found.
pub async fn machine_provider(
    profile: &str,
    region: &str,
) -> Result<Arc<dyn CredentialProvider<Credential = AwsCredential>>, AppError> {
    let mut loader = aws_config::defaults(BehaviorVersion::latest())
        .region(aws_config::Region::new(region.to_string()));
    if !profile.trim().is_empty() {
        loader = loader.profile_name(profile.trim());
    }
    let provider = loader
        .load()
        .await
        .credentials_provider()
        .ok_or_else(|| AppError::new(NO_LOGIN_MSG))?;
    provider
        .provide_credentials()
        .await
        .map_err(|e| AppError::new(format!("{NO_LOGIN_MSG}: {e}")))?;
    Ok(Arc::new(MachineCredentials(provider)))
}
