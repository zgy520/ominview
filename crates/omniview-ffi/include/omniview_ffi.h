#ifndef OMNIVIEW_FFI_H
#define OMNIVIEW_FFI_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define OMNIVIEW_FFI_ABI_VERSION 1u

typedef struct OmniViewEngineHandle OmniViewEngineHandle;

typedef struct OvBytes {
    uint8_t *ptr;
    size_t len;
    size_t cap;
} OvBytes;

typedef struct OvResult {
    bool ok;
    OvBytes data;
    OvBytes mime;
    OvBytes error_json;
} OvResult;

typedef void (*OvEventCallback)(
    void *user_data,
    const uint8_t *event_json_ptr,
    size_t event_json_len
);

typedef struct OvHostConfig {
    uint8_t platform_kind; /* 0=Windows, 1=MacOs, 2=Linux, 3=Android, 4=Ios, 5=IpadOs, 6=Other */
    uint8_t form_factor;   /* 0=Desktop, 1=Tablet, 2=Phone */
    uint8_t plugin_policy; /* 0=DynamicDownload, 1=StaticBundled, 2=HostNativeBridge */
    const char *device_id;
    const char *app_data_dir_uri;
    const char *cache_dir_uri;
    const char *plugin_dir_uri;
    const char *log_dir_uri;
    const char *system_locale; /* nullable */
    OvEventCallback event_cb;  /* nullable */
    void *event_user_data;     /* nullable */
} OvHostConfig;

uint32_t omniview_abi_version(void);

void omniview_bytes_free(OvBytes bytes);
void omniview_result_free(OvResult result);

OmniViewEngineHandle *omniview_engine_create(
    const OvHostConfig *config,
    OvBytes *out_error_json
);

void omniview_engine_destroy(OmniViewEngineHandle *handle);

OvResult omniview_doc_open(
    OmniViewEngineHandle *handle,
    const char *uri_utf8
);

OvResult omniview_doc_close(
    OmniViewEngineHandle *handle,
    uint64_t doc_id
);

OvResult omniview_doc_invoke(
    OmniViewEngineHandle *handle,
    uint64_t doc_id,
    const char *action_utf8,
    const char *payload_json_utf8,
    uint64_t request_id
);

OvResult omniview_provider_invoke(
    OmniViewEngineHandle *handle,
    const char *viewer_kind_utf8,
    const char *action_utf8,
    const char *payload_json_utf8,
    uint64_t request_id
);

OvResult omniview_read_doc_asset(
    OmniViewEngineHandle *handle,
    uint64_t doc_id,
    const char *sub_path_utf8,
    const char *query_utf8,
    uint64_t request_id
);

void omniview_request_cancel(
    OmniViewEngineHandle *handle,
    uint64_t request_id
);

#ifdef __cplusplus
}
#endif

#endif /* OMNIVIEW_FFI_H */
